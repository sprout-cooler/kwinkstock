/**
 * 文件入库共用逻辑：上传（uploaded/YYYY/MM/）与采集（collected/YYYY/MM/<sha前2>/）。
 * 统一流程：落盘 → sha256 → 去重判定 → insertAssetRow → 缩略图入队 → 应用标签/备注。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import type { Readable } from 'node:stream';
import { config } from '../config.js';
import { getSqlite } from '../db/index.js';
import { reindexAsset } from '../db/fts.js';
import { probe } from './ffmpeg.js';
import { DuplicateAssetError, insertAssetRow } from './asset-insert.js';
import { baseName, extOf, hasThumbPipeline, isMediaKind, kindOfFile } from './kinds.js';
import { absToRel } from './paths.js';
import { enqueueThumb } from './thumb-queue.js';
import { readImageExif } from './thumbs.js';
import { assertTagsExist } from '../modules/tags.js';
import type { AssetJson } from './asset-json.js';
import { toAssetJson } from './asset-json.js';
import type { AssetDbRow } from './asset-json.js';

export type IngestLayout = 'uploaded' | 'collected';

export interface IngestInput {
  filename: string;
  stream: Readable;
  layout: IngestLayout;
  note?: string;
  tagIds?: string[];
  sourceUrl?: string | null;
}

export type IngestOutcome =
  | { status: 'imported'; asset: AssetJson }
  | { status: 'duplicate'; existingId: string }
  | { status: 'failed'; reason: string };

/** 今天的 YYYY/MM（本地时区） */
function yyyyMm(d = new Date()): string {
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** 清理上传文件名：只保留基名，去掉路径分隔符与控制字符 */
export function sanitizeFilename(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? 'file';
  // 去掉控制字符与 Windows 保留字符
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').trim();
  return cleaned.length > 0 ? cleaned.slice(0, 200) : 'file';
}

/**
 * 落盘 + 入库。
 * uploaded 布局：uploaded/YYYY/MM/<原名>（同名加序号）
 * collected 布局：collected/YYYY/MM/<sha前2>/<sha256>.<ext>
 */
export async function ingestFile(input: IngestInput): Promise<IngestOutcome> {
  const filename = sanitizeFilename(input.filename);
  const ext = extOf(filename);
  const kind = kindOfFile(filename);

  if (input.layout === 'uploaded') {
    return ingestUploaded({ ...input, filename, ext, kind });
  }
  return ingestCollected({ ...input, filename, ext, kind });
}

interface Prepared {
  filename: string;
  ext: string;
  kind: ReturnType<typeof kindOfFile>;
}

async function ingestUploaded(
  input: IngestInput & Prepared,
): Promise<IngestOutcome> {
  const dirAbs = path.join(config.libraryRoot, 'uploaded', yyyyMm());
  try {
    await fsp.mkdir(dirAbs, { recursive: true });
  } catch (e) {
    return { status: 'failed', reason: `无法创建上传目录: ${e instanceof Error ? e.message : String(e)}` };
  }

  // 先写临时文件算 sha256，再决定最终路径
  const tmpAbs = path.join(config.tmpDir, `up-${randomUUID()}`);
  let size = 0;
  try {
    await pipeline(input.stream, createWriteStreamWithHash(tmpAbs, (n) => {
      size = n;
    }));
  } catch (e) {
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
    return { status: 'failed', reason: `写入失败: ${e instanceof Error ? e.message : String(e)}` };
  }

  const sha = await sha256OfFile(tmpAbs);
  const dup = findBySha(sha);
  if (dup) {
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
    return { status: 'duplicate', existingId: dup.id };
  }

  const destAbs = await uniquePath(dirAbs, input.filename);
  try {
    await fsp.rename(tmpAbs, destAbs);
  } catch {
    // 跨分区降级 copy
    await fsp.copyFile(tmpAbs, destAbs);
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
  }

  return finalizeIngest({
    absPath: destAbs,
    size,
    sha,
    kind: input.kind,
    note: input.note,
    tagIds: input.tagIds,
    sourceUrl: input.sourceUrl ?? null,
  });
}

async function ingestCollected(
  input: IngestInput & Prepared,
): Promise<IngestOutcome> {
  const monthDir = path.join(config.libraryRoot, 'collected', yyyyMm());
  const tmpAbs = path.join(config.tmpDir, `col-${randomUUID()}`);
  let size = 0;
  try {
    await pipeline(input.stream, createWriteStreamWithHash(tmpAbs, (n) => {
      size = n;
    }));
  } catch (e) {
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
    return { status: 'failed', reason: `写入失败: ${e instanceof Error ? e.message : String(e)}` };
  }

  const sha = await sha256OfFile(tmpAbs);
  const dup = findBySha(sha);
  if (dup) {
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
    return { status: 'duplicate', existingId: dup.id };
  }

  // 契约：collected/YYYY/MM/<sha256前2>/<sha256>.<ext>
  const shard = sha.slice(0, 2);
  const dirAbs = path.join(monthDir, shard);
  await fsp.mkdir(dirAbs, { recursive: true });
  const finalName = input.ext ? `${sha}.${input.ext}` : sha;
  const destAbs = path.join(dirAbs, finalName);
  try {
    await fsp.rename(tmpAbs, destAbs);
  } catch {
    await fsp.copyFile(tmpAbs, destAbs);
    await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
  }

  return finalizeIngest({
    absPath: destAbs,
    size,
    sha,
    kind: input.kind,
    note: input.note,
    tagIds: input.tagIds,
    sourceUrl: input.sourceUrl ?? null,
  });
}

async function finalizeIngest(args: {
  absPath: string;
  size: number;
  sha: string;
  kind: ReturnType<typeof kindOfFile>;
  note?: string;
  tagIds?: string[];
  sourceUrl?: string | null;
}): Promise<IngestOutcome> {
  const rel = absToRel(args.absPath);
  const ext = extOf(args.absPath);

  // 元数据（尽力而为）
  let width: number | undefined;
  let height: number | undefined;
  let durationMs = 0;
  let meta: Record<string, unknown> = {};
  let exif: Record<string, unknown> = {};

  if (isMediaKind(args.kind)) {
    const p = await probe(args.absPath);
    if (p) {
      width = p.width || undefined;
      height = p.height || undefined;
      durationMs = p.durationMs;
      meta = {
        videoCodec: p.videoCodec ?? undefined,
        audioCodec: p.audioCodec ?? undefined,
        bitrate: p.bitrate || undefined,
        container: p.container ?? undefined,
      };
    }
  } else if (args.kind === 'image') {
    const e = await readImageExif(args.absPath);
    if (e) exif = e;
  }

  let assetId: string;
  try {
    assetId = insertAssetRow({
      kind: args.kind,
      name: baseName(args.absPath),
      ext,
      size: args.size,
      width,
      height,
      durationMs,
      sha256: args.sha,
      path: rel,
      thumbStatus: hasThumbPipeline(args.kind) ? 'pending' : 'none',
      exif,
      meta,
      note: args.note ?? '',
      sourceUrl: args.sourceUrl,
      status: 'inbox',
    });
  } catch (e) {
    if (e instanceof DuplicateAssetError) return { status: 'duplicate', existingId: e.existingId };
    return { status: 'failed', reason: e instanceof Error ? e.message : String(e) };
  }

  if (args.tagIds && args.tagIds.length > 0) {
    try {
      const valid = assertTagsExist([...new Set(args.tagIds)]);
      const sqlite = getSqlite();
      const stmt = sqlite.prepare(
        `INSERT INTO asset_tag (assetId, tagId) VALUES (?,?) ON CONFLICT DO NOTHING`,
      );
      for (const tid of valid) stmt.run(assetId, tid);
    } catch {
      // 标签非法不阻断入库
    }
  }

  reindexAsset(assetId);
  if (hasThumbPipeline(args.kind)) {
    try {
      enqueueThumb(assetId);
    } catch {
      /* ignore */
    }
  }

  const row = getSqlite().prepare(`SELECT * FROM asset WHERE id=?`).get(assetId) as AssetDbRow;
  return { status: 'imported', asset: toAssetJson(row) };
}

function findBySha(sha: string): { id: string } | null {
  const r = getSqlite().prepare(`SELECT id FROM asset WHERE sha256=?`).get(sha) as
    | { id: string }
    | undefined;
  return r ?? null;
}

/** 目标目录下的唯一文件名 */
async function uniquePath(dirAbs: string, filename: string): Promise<string> {
  const ext = extOf(filename);
  const stem = baseName(filename);
  let candidate = path.join(dirAbs, filename);
  let n = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dirAbs, `${stem}_${n}${ext ? `.${ext}` : ''}`);
    n++;
    if (n > 9999) {
      candidate = path.join(dirAbs, `${stem}_${Date.now()}${ext ? `.${ext}` : ''}`);
      break;
    }
  }
  return candidate;
}

async function sha256OfFile(abs: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(abs), hash);
  return hash.digest('hex');
}

/** 写流同时统计字节数 */
function createWriteStreamWithHash(
  dest: string,
  onBytes: (n: number) => void,
): fs.WriteStream {
  let bytes = 0;
  const ws = fs.createWriteStream(dest);
  ws.on('data', (chunk: Buffer | string) => {
    bytes += typeof chunk === 'string' ? Buffer.byteLength(chunk) : chunk.length;
  });
  ws.on('close', () => onBytes(bytes));
  return ws;
}
