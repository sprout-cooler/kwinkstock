/**
 * 扩展名 → kind / 能力判定（契约 Asset.kind 枚举）。
 */
export type AssetKind = 'image' | 'video' | 'audio' | 'doc' | 'font' | 'psd' | 'lut' | 'other';

const IMAGE = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'heif',
  'avif', 'jxl', 'svg', 'ico', 'jfif', 'raw', 'cr2', 'cr3', 'nef', 'arw',
  'dng', 'orf', 'rw2', 'raf', 'psb', 'tga',
]);

const VIDEO = new Set([
  'mp4', 'mov', 'm4v', 'mkv', 'webm', 'avi', 'flv', 'wmv', 'mpg', 'mpeg',
  'm2ts', 'mts', 'ts', '3gp', 'rmvb', 'vob', 'ogv', 'mxf', 'asf',
]);

const AUDIO = new Set([
  'mp3', 'wav', 'flac', 'aac', 'm4a', 'ogg', 'oga', 'opus', 'wma',
  'aiff', 'aif', 'amr', 'mid', 'midi',
]);

const FONT = new Set(['ttf', 'otf', 'woff', 'woff2', 'eot', 'ttc', 'dfont']);

const PSD = new Set(['psd']);

const LUT = new Set(['cube', '3dl', 'look']);

/** 可预览的文档（PDF 单独有缩略图管线） */
const DOC = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md',
  'rtf', 'odt', 'ods', 'odp', 'epub', 'csv', 'json', 'xml', 'html', 'htm',
]);

/** 仅取小写扩展名，不含点 */
export function extOf(nameOrPath: string): string {
  const base = nameOrPath.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return '';
  return base.slice(dot + 1).toLowerCase();
}

/** 文件名主干（不含扩展名） */
export function baseName(nameOrPath: string): string {
  const base = nameOrPath.replace(/\\/g, '/').split('/').pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(0, dot) : base;
}

export function kindOfExt(ext: string): AssetKind {
  const e = ext.toLowerCase();
  if (IMAGE.has(e)) return 'image';
  if (VIDEO.has(e)) return 'video';
  if (AUDIO.has(e)) return 'audio';
  if (FONT.has(e)) return 'font';
  if (PSD.has(e)) return 'psd';
  if (LUT.has(e)) return 'lut';
  if (DOC.has(e)) return 'doc';
  return 'other';
}

export function kindOfFile(nameOrPath: string): AssetKind {
  return kindOfExt(extOf(nameOrPath));
}

/** 该 kind 是否需要 ffmpeg 元数据/抽帧 */
export function isMediaKind(kind: AssetKind): boolean {
  return kind === 'video' || kind === 'audio';
}

/** 该 kind 是否有可生成的缩略图（非占位失败） */
export function hasThumbPipeline(kind: AssetKind): boolean {
  return (
    kind === 'image' || kind === 'video' || kind === 'audio' ||
    kind === 'doc' || kind === 'font' || kind === 'psd'
  );
}

export const ALL_KINDS: readonly AssetKind[] = [
  'image', 'video', 'audio', 'doc', 'font', 'psd', 'lut', 'other',
];

export function isAssetKind(v: unknown): v is AssetKind {
  return typeof v === 'string' && (ALL_KINDS as readonly string[]).includes(v);
}
