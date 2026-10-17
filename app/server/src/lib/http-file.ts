/**
 * HTTP Range 流式发送（手写，不引 @fastify/range）。
 * 支持单区间 `bytes=start-end`，非法 Range 回 416。
 */
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyReply, FastifyRequest } from 'fastify';

export interface RangeSpec {
  start: number;
  end: number;
}

export function parseRange(header: string | undefined, size: number): RangeSpec | 'invalid' | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return 'invalid';
  const startRaw = m[1] ?? '';
  const endRaw = m[2] ?? '';
  if (startRaw === '' && endRaw === '') return 'invalid';

  let start: number;
  let end: number;
  if (startRaw === '') {
    // bytes=-N → 最后 N 字节
    const suffix = Number.parseInt(endRaw, 10);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    start = Math.max(0, size - suffix);
    end = size - 1;
  } else {
    start = Number.parseInt(startRaw, 10);
    end = endRaw === '' ? size - 1 : Number.parseInt(endRaw, 10);
    if (!Number.isFinite(start) || !Number.isFinite(end)) return 'invalid';
    if (end > size - 1) end = size - 1;
  }
  if (size === 0 || start > end || start >= size) return 'invalid';
  return { start, end };
}

export interface SendFileOpts {
  contentType: string;
  /** 下载文件名（设置 Content-Disposition） */
  downloadName?: string;
  /** inline | attachment */
  disposition?: 'inline' | 'attachment';
  cacheSeconds?: number;
}

/**
 * 发送文件（支持 Range）。返回 true 表示已处理。
 */
export async function sendFileWithRange(
  req: FastifyRequest,
  reply: FastifyReply,
  absPath: string,
  opts: SendFileOpts,
): Promise<boolean> {
  let stat: fs.Stats;
  try {
    stat = await fs.promises.stat(absPath);
    if (!stat.isFile()) return false;
  } catch {
    return false;
  }

  const size = stat.size;
  const cache = opts.cacheSeconds ?? 0;
  if (cache > 0) {
    reply.header('Cache-Control', `private, max-age=${cache}`);
  } else {
    reply.header('Cache-Control', 'private, no-store');
  }
  reply.header('Accept-Ranges', 'bytes');
  reply.header('Content-Type', opts.contentType);

  if (opts.disposition) {
    const name = opts.downloadName
      ? encodeURIComponent(opts.downloadName)
      : '';
    const star = opts.downloadName ? `filename*=UTF-8''${name}` : '';
    reply.header(
      'Content-Disposition',
      `${opts.disposition}${opts.downloadName ? `; filename="${asciiFallback(opts.downloadName)}"${star ? `; ${star}` : ''}` : ''}`,
    );
  }

  const range = parseRange(req.headers.range, size);
  if (range === 'invalid') {
    reply.header('Content-Range', `bytes */${size}`);
    reply.code(416);
    await reply.send();
    return true;
  }

  if (!range) {
    reply.header('Content-Length', String(size));
    reply.code(200);
    await reply.send(createReadStream(absPath, 0, size - 1, size));
    return true;
  }

  reply.header('Content-Range', `bytes ${range.start}-${range.end}/${size}`);
  reply.header('Content-Length', String(range.end - range.start + 1));
  reply.code(206);
  await reply.send(createReadStream(absPath, range.start, range.end, size));
  return true;
}

function createReadStream(absPath: string, start: number, end: number, size: number): fs.ReadStream {
  void size;
  return fs.createReadStream(absPath, { start, end });
}

/** 非 ASCII 文件名降级（部分浏览器不支持 filename*） */
function asciiFallback(name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/"/g, "'");
  return ascii.length > 0 ? ascii : 'download';
}

/** 按扩展名猜 Content-Type（够用即可，不引 mime 全量表） */
const MIME: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif',
  webp: 'image/webp', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', svg: 'image/svg+xml',
  ico: 'image/x-icon', jxl: 'image/jxl',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm',
  mkv: 'video/x-matroska', avi: 'video/x-msvideo', flv: 'video/x-flv',
  wmv: 'video/x-ms-wmv', mpg: 'video/mpeg', mpeg: 'video/mpeg', ts: 'video/mp2t',
  m2ts: 'video/mp2t', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', wav: 'audio/wav', flac: 'audio/flac', aac: 'audio/aac',
  m4a: 'audio/mp4', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/opus',
  wma: 'audio/x-ms-wma', aiff: 'audio/aiff', aif: 'audio/aiff',
  pdf: 'application/pdf', zip: 'application/zip',
  txt: 'text/plain; charset=utf-8', md: 'text/markdown; charset=utf-8',
  csv: 'text/csv; charset=utf-8', json: 'application/json',
  xml: 'application/xml', html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8',
  ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
  psd: 'image/vnd.adobe.photoshop', psb: 'image/vnd.adobe.photoshop',
  cube: 'text/plain; charset=utf-8', '3dl': 'text/plain; charset=utf-8',
};

export function mimeOf(absPath: string): string {
  const ext = path.extname(absPath).slice(1).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}

/** webp 缩略图固定 MIME */
export const MIME_WEBP = 'image/webp';
