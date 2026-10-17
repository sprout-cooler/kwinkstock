/**
 * 路径安全（契约 §Asset「路径安全铁律」）与库内路径工具。
 *
 * 铁律：任何来自请求体的 path 字段，必须 posix.normalize() 后校验
 *  - 不以 `..` 开头
 *  - 不含 `..` 段
 *  - 解析后仍在库根目录内
 * 否则 400。
 */
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { ApiError } from './envelope.js';

/** 把任意分隔符统一成 POSIX */
export function toPosix(p: string): string {
  return p.replace(/\\/g, '/');
}

/**
 * 校验并归一化一个「库内相对路径」（来自请求体）。
 * 返回归一化后的 POSIX 相对路径（不含前导斜杠）。
 * @throws ApiError 400
 */
export function safeRelPath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw ApiError.badRequest('path 不能为空');
  }
  if (input.length > 4096 || input.includes('\0')) {
    throw ApiError.badRequest('path 非法');
  }
  const posix = toPosix(input).replace(/^\/+/, '');
  const normalized = path.posix.normalize(posix);
  if (normalized === '.' || normalized === '') {
    throw ApiError.badRequest('path 非法');
  }
  if (normalized.startsWith('..') || normalized.split('/').includes('..')) {
    throw ApiError.badRequest('path 不能逃逸库根目录');
  }
  // 二次保险：解析成绝对路径后必须仍在库根内
  const abs = path.resolve(config.libraryRoot, normalized);
  if (!isInsideLibrary(abs)) {
    throw ApiError.badRequest('path 不能逃逸库根目录');
  }
  return normalized;
}

/** 绝对路径是否在库根内 */
export function isInsideLibrary(abs: string): boolean {
  const root = path.resolve(config.libraryRoot);
  const target = path.resolve(abs);
  if (target === root) return true;
  const rel = path.relative(root, target);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

/** 绝对路径 → 库内 POSIX 相对路径 */
export function absToRel(abs: string): string {
  const rel = path.relative(path.resolve(config.libraryRoot), path.resolve(abs));
  return toPosix(rel);
}

/** 库内 POSIX 相对路径 → 绝对路径（不校验，用于内部已知安全路径） */
export function relToAbs(rel: string): string {
  return path.resolve(config.libraryRoot, toPosix(rel));
}

/** 校验并返回库内绝对路径（用于读文件） */
export function safeAbsFromRel(rel: string): string {
  return relToAbs(safeRelPath(rel));
}

/** 确保目录存在（库内创建） */
export function ensureLibDir(rel: string): string {
  const abs = relToAbs(rel);
  fs.mkdirSync(abs, { recursive: true });
  return abs;
}

export const DEFAULT_EXCLUDE_DIRS = ['@eaDir', '#recycle', '#snapshot'] as const;
const DEFAULT_EXCLUDE_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** 是否应跳过的目录名 */
export function isExcludedDirName(name: string, extra: readonly string[] = []): boolean {
  if (DEFAULT_EXCLUDE_DIRS.includes(name as (typeof DEFAULT_EXCLUDE_DIRS)[number])) return true;
  if (name.startsWith('_') || name.startsWith('.')) return true;
  return extra.includes(name);
}

/** 是否应跳过的文件名 */
export function isExcludedFileName(name: string): boolean {
  if (DEFAULT_EXCLUDE_FILES.has(name)) return true;
  return name.startsWith('.') || name.startsWith('~$');
}
