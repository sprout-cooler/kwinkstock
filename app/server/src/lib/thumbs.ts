/**
 * 缩略图产物生成（各 kind 的具体实现）。
 * 输出统一为 webp：320（网格）/ 1280（灯箱）。
 *
 * sharp / pdf-to-img / opentype.js 均为重量级或可选依赖，
 * 这里全部用动态 import，缺任一个都只降级不崩溃。
 */
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { extractFrame, extractWaveform } from './ffmpeg.js';
import type sharpStatic from 'sharp';

type SharpFn = typeof sharpStatic;

export const THUMB_SIZES = [320, 1280] as const;
export type ThumbSize = (typeof THUMB_SIZES)[number];

let _sharp: SharpFn | null | undefined;

async function getSharp(): Promise<SharpFn | null> {
  if (_sharp !== undefined) return _sharp;
  try {
    const mod = await import('sharp');
    _sharp = ((mod as unknown as { default?: SharpFn }).default ??
      (mod as unknown as SharpFn)) as SharpFn;
  } catch {
    _sharp = null;
  }
  return _sharp;
}

/** 缩略图落盘路径：thumbs/<assetId>/<size>.webp */
export function thumbPath(assetId: string, size: ThumbSize): string {
  return path.join(config.thumbsDir, assetId, `${size}.webp`);
}

export function audioWavePath(assetId: string): string {
  return path.join(config.thumbsDir, assetId, 'wave.png');
}

/** 占位图（无法生成时用它，保证前端拿得到 320 而非一直 404） */
export async function writePlaceholder(assetId: string, sizes: readonly ThumbSize[]): Promise<boolean> {
  const sharp = await getSharp();
  if (!sharp) return false;
  try {
    for (const size of sizes) {
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
  <rect width="100%" height="100%" fill="#1c1f26"/>
  <text x="50%" y="50%" fill="#5b6270" font-size="${Math.round(size / 10)}"
        font-family="sans-serif" text-anchor="middle" dominant-baseline="middle">N/A</text>
</svg>`;
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(Buffer.from(svg)).webp({ quality: 70 }).toFile(dest);
    }
    return true;
  } catch {
    return false;
  }
}

/** 图片：sharp 出双档 webp，并回传尺寸 */
export async function makeImageThumbs(
  assetId: string,
  src: string,
  quality: number,
): Promise<{ width: number; height: number } | null> {
  const sharp = await getSharp();
  if (!sharp) return null;
  try {
    const meta = await sharp(src, { failOn: 'none' }).metadata();
    for (const size of THUMB_SIZES) {
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(src, { failOn: 'none' })
        .rotate()
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toFile(dest);
    }
    return { width: meta.width ?? 0, height: meta.height ?? 0 };
  } catch {
    return null;
  }
}

/** 视频：抽第 1s 帧 → 双档；可选多帧悬停 */
export async function makeVideoThumbs(
  assetId: string,
  src: string,
  quality: number,
  extraFrames = false,
): Promise<boolean> {
  const tmp = path.join(config.tmpDir, `frame-${assetId}-${Date.now()}.jpg`);
  try {
    const ok = await extractFrame(src, tmp, { atSec: 1, width: 1280 });
    if (!ok) return false;
    const sharp = await getSharp();
    if (!sharp) return false;
    for (const size of THUMB_SIZES) {
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(tmp).resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality }).toFile(dest);
    }
    if (extraFrames) {
      // 悬停多帧：10% / 30% / 60% 三个时间点（时长未知时用固定秒数，失败忽略）
      for (const at of [2, 5, 10]) {
        const f = path.join(config.tmpDir, `frame-${assetId}-h${at}.jpg`);
        const got = await extractFrame(src, f, { atSec: at, width: 640 });
        if (!got) break;
        const dest = path.join(config.thumbsDir, assetId, `hover-${at}.webp`);
        await sharp(f).resize({ width: 640, withoutEnlargement: true }).webp({ quality: 70 }).toFile(dest);
      }
    }
    return true;
  } catch {
    return false;
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

/** 音频：波形图 → 双档 webp */
export async function makeAudioThumbs(assetId: string, src: string, quality: number): Promise<boolean> {
  const wave = audioWavePath(assetId);
  try {
    const ok = await extractWaveform(src, wave, 1280);
    if (!ok) return false;
    const sharp = await getSharp();
    if (!sharp) return false;
    for (const size of THUMB_SIZES) {
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(wave)
        .resize({ width: size, height: Math.round((size / 1280) * 320), fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toFile(dest);
    }
    return true;
  } catch {
    return false;
  }
}

/** PDF：pdf-to-img（wasm）首页；失败退化占位 */
export async function makePdfThumb(assetId: string, src: string, quality: number): Promise<boolean> {
  try {
    const mod = (await import('pdf-to-img')) as unknown as {
      pdf: (input: string | Buffer | Uint8Array, opts?: Record<string, unknown>) => AsyncIterable<unknown>;
    };
    const doc = await mod.pdf(src, { scale: 2 });
    let first: Buffer | null = null;
    for await (const page of doc) {
      const buf = toBuffer(page);
      if (buf) {
        first = buf;
        break;
      }
    }
    if (!first) return false;
    const sharp = await getSharp();
    if (!sharp) return false;
    for (const size of THUMB_SIZES) {
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(first)
        .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
        .webp({ quality })
        .toFile(dest);
    }
    return true;
  } catch {
    return false;
  }
}

function toBuffer(page: unknown): Buffer | null {
  if (Buffer.isBuffer(page)) return page;
  if (page instanceof Uint8Array) return Buffer.from(page);
  if (page && typeof page === 'object' && 'data' in page) {
    const d = (page as { data: unknown }).data;
    if (Buffer.isBuffer(d)) return d;
    if (d instanceof Uint8Array) return Buffer.from(d);
  }
  return null;
}

/** 字体：opentype.js 渲染 "Aa 永久" 样张 */
export async function makeFontThumb(assetId: string, src: string, quality: number): Promise<boolean> {
  try {
    const { readFile } = await import('node:fs/promises');
    const buf = await readFile(src);
    const ot = (await import('opentype.js')) as unknown as {
      parse: (b: Uint8Array) => { getPath: (t: string, x: number, y: number, s: number) => { toPathData: (d?: number) => string } };
    };
    const font = ot.parse(buf);
    const glyph = font.getPath('Aa 永久', 40, 200, 120);
    const d = glyph.toPathData(2);
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240" viewBox="0 0 320 240">
  <rect width="100%" height="100%" fill="#f4f2ee"/>
  <path d="${d}" fill="#22252b"/>
  <text x="160" y="30" fill="#8a8f98" font-size="14" font-family="sans-serif"
        text-anchor="middle">${escapeXml(path.basename(src))}</text>
</svg>`;
    const sharp = await getSharp();
    if (!sharp) return false;
    for (const size of THUMB_SIZES) {
      const dest = thumbPath(assetId, size);
      await mkdir(path.dirname(dest), { recursive: true });
      await sharp(Buffer.from(svg))
        .resize({ width: size, height: Math.round((size / 320) * 240), fit: 'inside' })
        .webp({ quality })
        .toFile(dest);
    }
    return true;
  } catch {
    return false;
  }
}

function escapeXml(s: string): string {
  return s.replace(/[<>&"']/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : c === '"' ? '&quot;' : '&apos;',
  );
}

/** 读取图片 EXIF（sharp） */
export async function readImageExif(src: string): Promise<Record<string, unknown> | null> {
  const sharp = await getSharp();
  if (!sharp) return null;
  try {
    const meta = await sharp(src, { failOn: 'none' }).metadata();
    const out: Record<string, unknown> = {};
    if (meta.exif) {
      const parsed = parseExifIfd(meta.exif);
      if (parsed.Make) out.camera = [parsed.Make, parsed.Model].filter(Boolean).join(' ').trim() || undefined;
      if (parsed.Model && !out.camera) out.camera = String(parsed.Model);
      if (parsed.ISO) out.iso = Number(parsed.ISO) || undefined;
      if (parsed.FocalLength) out.focalLength = `${parsed.FocalLength}mm`;
      if (parsed.DateTimeOriginal) {
        const t = exifDateToIso(String(parsed.DateTimeOriginal));
        if (t) out.shotAt = t;
      }
    }
    if (meta.orientation !== undefined) out.orientation = meta.orientation;
    return Object.keys(out).length > 0 ? out : null;
  } catch {
    return null;
  }
}

/** 极简 TIFF/EXIF IFD 解析：只取需要的几个 tag */
function parseExifIfd(buf: Buffer): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  try {
    // TIFF header: "II"(小端) / "MM"(大端) + 0x002A + offset
    const le = buf.toString('ascii', 0, 2) === 'II';
    const u16 = (o: number) => (le ? buf.readUInt16LE(o) : buf.readUInt16BE(o));
    const u32 = (o: number) => (le ? buf.readUInt32LE(o) : buf.readUInt32BE(o));
    const readStr = (o: number, len: number) => buf.toString(le ? 'latin1' : 'ascii', o, o + len).replace(/\0+$/, '');
    if (u16(2) !== 0x002a) return out;
    const ifd0 = u32(4);
    const count = u16(ifd0);
    for (let i = 0; i < count; i++) {
      const e = ifd0 + 2 + i * 12;
      const tag = u16(e);
      const type = u16(e + 2);
      const num = u32(e + 4);
      if (tag === 0x010f || tag === 0x0110) {
        out[tag === 0x010f ? 'Make' : 'Model'] = readStr(u32(e + 8), num);
      } else if (tag === 0x8827) {
        out.ISO = num;
      } else if (tag === 0x920a) {
        out.FocalLength = type === 5 ? u32(u32(e + 8)) / 100 : u32(e + 8) / 100;
      } else if (tag === 0x9003 || tag === 0x0132) {
        const s = readStr(u32(e + 8), num);
        if (tag === 0x9003) out.DateTimeOriginal = s;
      }
    }
  } catch {
    /* ignore */
  }
  return out;
}

/** "2024:05:03 12:30:00" → ISO */
function exifDateToIso(s: string): string | null {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(s.trim());
  if (!m) return null;
  const d = new Date(
    Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6])),
  );
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** 占位 SVG 直写（无 sharp 时最后的兜底，尽量返回 png 以外的可读内容） */
export async function writeRawPlaceholderSvg(assetId: string, text: string): Promise<void> {
  const dest = path.join(config.thumbsDir, assetId, 'placeholder.svg');
  await mkdir(path.dirname(dest), { recursive: true });
  await writeFile(dest, `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="320"><rect width="100%" height="100%" fill="#1c1f26"/><text x="50%" y="50%" fill="#5b6270" font-size="24" text-anchor="middle">${escapeXml(text)}</text></svg>`);
}
