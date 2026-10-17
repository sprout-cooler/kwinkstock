/**
 * 运行期配置：全部来自环境变量，带本地开发默认值。
 * 契约见 docs/api-contract.md 的「环境变量」表。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
/** app/server 根目录（src 的上一级，dist 的上一级都成立） */
export const SERVER_ROOT = path.resolve(here, '..');
/** 仓库根目录 */
export const REPO_ROOT = path.resolve(SERVER_ROOT, '..', '..');

function envStr(key: string, fallback: string): string {
  const v = process.env[key];
  return v === undefined || v === '' ? fallback : v;
}

function envInt(key: string, fallback: number): number {
  const v = process.env[key];
  if (v === undefined || v === '') return fallback;
  const n = Number.parseInt(v, 10);
  return Number.isFinite(n) ? n : fallback;
}

function envList(key: string): string[] {
  const v = process.env[key];
  if (!v) return [];
  return v
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 确保目录存在；返回是否成功 */
function ensureDir(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    return true;
  } catch {
    return false;
  }
}

/** 目录可写探测（真正写一个探针文件再删，比 access() 可靠） */
function isWritable(dir: string): boolean {
  const probe = path.join(dir, `.kw-write-probe-${process.pid}`);
  try {
    fs.writeFileSync(probe, 'ok');
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * 解析 DATA_DIR：优先用户指定；不可写则降级到 os.tmpdir()，保证不崩溃。
 */
function resolveDataDir(): { dataDir: string; degraded: boolean } {
  const raw = envStr('DATA_DIR', '/data');
  const resolved = path.resolve(raw);
  if (ensureDir(resolved) && isWritable(resolved)) return { dataDir: resolved, degraded: false };
  const fallback = path.join(os.tmpdir(), 'kwinkstock-data');
  ensureDir(fallback);
  return { dataDir: fallback, degraded: true };
}

const dataDirInfo = resolveDataDir();

export const config = {
  appVersion: envStr('APP_VERSION', '0.1.0'),
  gatewayPrefix: envStr('GATEWAY_PREFIX', '/app/kwinkstock'),
  socketPath: envStr('SOCKET_PATH', ''),
  host: envStr('HOST', '0.0.0.0'),
  port: envInt('PORT', 8787),
  libraryRoot: path.resolve(envStr('LIBRARY_ROOT', '/library')),
  dataDir: dataDirInfo.dataDir,
  /** DATA_DIR 是否降级到了临时目录 */
  dataDirDegraded: dataDirInfo.degraded,
  dbFile: path.join(dataDirInfo.dataDir, 'kwinkstock.db'),
  thumbsDir: path.join(dataDirInfo.dataDir, 'thumbs'),
  proxyDir: path.join(dataDirInfo.dataDir, 'proxy'),
  logFile: path.join(dataDirInfo.dataDir, 'app.log'),
  tmpDir: path.join(dataDirInfo.dataDir, 'tmp'),
  ffmpegPath: envStr('FFMPEG_PATH', ''),
  ffprobePath: envStr('FFPROBE_PATH', ''),
  webRoot: path.resolve(envStr('WEB_ROOT', path.join(SERVER_ROOT, '..', 'web', 'dist'))),
  scanIncludeDirs: envList('SCAN_INCLUDE_DIRS'),
  scanExcludeDirs: envList('SCAN_EXCLUDE_DIRS'),
  corsOrigins: envList('CORS_ORIGINS'),
  /** 网关 socket 目录（fnOS 注入） */
  trimAppDest: envStr('TRIM_APPDEST', ''),
} as const;

export type AppConfig = typeof config;

/** 启动时把几个子目录建出来（失败不致命，用到时再报错） */
export function ensureRuntimeDirs(): void {
  for (const dir of [config.dataDir, config.thumbsDir, config.proxyDir, config.tmpDir]) {
    ensureDir(dir);
  }
}
