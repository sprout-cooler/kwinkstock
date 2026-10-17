/**
 * 入库扫描器：
 *  - 递归遍历 LIBRARY_ROOT（只读扫描，绝不改动用户文件）
 *  - 目录 mtime 未变 → 整树跳过（增量，缓存存 settings 表）
 *  - 文件算 sha256，命中已有素材 → skip（去重）
 *  - ffprobe / 图片解析元数据 → 写 asset → 入队缩略图
 *  - 库内文件消失 → deleted=1（软删，不动用户文件）
 *  - 扫描进度实时写 task 表 + 内存态（/api/scan/status 可读）
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { config } from '../config.js';
import { getSqlite } from '../db/index.js';
import { reindexAsset } from '../db/fts.js';
import { probe } from './ffmpeg.js';
import { baseName, extOf, hasThumbPipeline, isMediaKind, kindOfFile } from './kinds.js';
import { absToRel, isExcludedDirName, isExcludedFileName } from './paths.js';
import { loadDirMtimeCache, saveDirMtimeCache } from './asset-query.js';
import { enqueueThumb } from './thumb-queue.js';
import { createTask, finishTask, updateTask } from './tasks.js';
import { readImageExif } from './thumbs.js';
import { insertAssetRow } from './asset-insert.js';

export interface ScanStatus {
  running: boolean;
  scanned: number;
  added: number;
  skipped: number;
  failed: number;
  startedAt: string | null;
  finishedAt: string | null;
  currentPath: string;
}

export interface ScanOptions {
  full?: boolean;
  includeDirs?: string[];
  excludeDirs?: string[];
}

const status: ScanStatus = {
  running: false,
  scanned: 0,
  added: 0,
  skipped: 0,
  failed: 0,
  startedAt: null,
  finishedAt: null,
  currentPath: '',
};

let currentTaskId: string | null = null;
let running = false;

export function getScanStatus(): ScanStatus {
  return { ...status };
}

export function isScanning(): boolean {
  return running;
}

/** 库根是否就绪（存在且可读） */
export function libraryReady(): boolean {
  try {
    return fs.existsSync(config.libraryRoot) && fs.statSync(config.libraryRoot).isDirectory();
  } catch {
    return false;
  }
}

/** 触发一次扫描，返回 taskId */
export function startScan(opts: ScanOptions = {}): { taskId: string } {
  if (running) {
    // 已在扫描中 → 幂等返回当前任务
    if (currentTaskId) return { taskId: currentTaskId };
    return { taskId: createTask({ type: 'scan', title: '扫描已在进行', state: 'running' }) };
  }

  const full = opts.full === true;
  const taskId = createTask({
    type: 'scan',
    title: full ? '全量扫描素材库' : '增量扫描素材库',
    detail: config.libraryRoot,
    state: 'pending',
  });
  currentTaskId = taskId;
  void runScan(taskId, { ...opts, full });
  return { taskId };
}

async function runScan(taskId: string, opts: ScanOptions): Promise<void> {
  const full = opts.full === true;
  running = true;
  Object.assign(status, {
    running: true,
    scanned: 0,
    added: 0,
    skipped: 0,
    failed: 0,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    currentPath: config.libraryRoot,
  });

  const includeDirs = opts.includeDirs ?? config.scanIncludeDirs;
  const excludeDirs = opts.excludeDirs ?? config.scanExcludeDirs;
  const mtimeCache = full ? {} : loadDirMtimeCache();
  const seenPaths = new Set<string>();
  const t0 = Date.now();

  updateTask(taskId, { state: 'running', progress: 1 });

  try {
    if (!libraryReady()) {
      throw new Error(`素材库根目录不可用: ${config.libraryRoot}`);
    }

    await walk(config.libraryRoot, 0);
    markMissingDeleted(seenPaths);

    if (full) saveDirMtimeCache({});
    else saveDirMtimeCache(mtimeCache);

    const elapsed = Math.max(1, Date.now() - t0);
    finishTask(
      taskId,
      'done',
      `扫描 ${status.scanned} 项，新增 ${status.added}，跳过 ${status.skipped}，失败 ${status.failed}（${elapsed}ms）`,
    );
  } catch (err) {
    finishTask(taskId, 'failed', undefined, err instanceof Error ? err.message : String(err));
  } finally {
    running = false;
    status.running = false;
    status.finishedAt = new Date().toISOString();
    status.currentPath = '';
    updateTask(taskId, { progress: 100 });
    currentTaskId = null;
  }

  /* ---------------- 内部实现 ---------------- */

  async function walk(dirAbs: string, depth: number): Promise<void> {
    if (depth > 32) return; // 防御异常深的目录树

    let entries: fs.Dirent[];
    let dirStat: fs.Stats;
    try {
      dirStat = await fsp.stat(dirAbs);
      entries = await fsp.readdir(dirAbs, { withFileTypes: true });
    } catch {
      status.failed++;
      return;
    }

    const relDir = absToRel(dirAbs);
    const mtimeKey = relDir === '' ? '.' : relDir;

    // 增量：目录 mtime 未变 → 整树跳过（其下文件视为仍存在）
    if (!full && mtimeCache[mtimeKey] === dirStat.mtimeMs) {
      collectExistingPrefix(relDir, seenPaths);
      status.currentPath = relDir;
      return;
    }
    mtimeCache[mtimeKey] = dirStat.mtimeMs;

    const subDirs: string[] = [];
    for (const entry of entries) {
      const name = entry.name;
      const abs = path.join(dirAbs, name);

      if (entry.isDirectory()) {
        if (isExcludedDirName(name, excludeDirs)) continue;
        if (includeDirs.length > 0 && !matchAny(includeDirs, relDir, name)) continue;
        subDirs.push(abs);
        continue;
      }
      if (!entry.isFile()) continue;
      if (isExcludedFileName(name)) continue;

      const rel = absToRel(abs);
      status.currentPath = rel;
      await handleFile(abs, rel);
    }

    for (const sub of subDirs) await walk(sub, depth + 1);

    const total = status.scanned + status.skipped + status.failed;
    updateTask(taskId, { progress: Math.min(99, total % 100) });
  }

  async function handleFile(abs: string, rel: string): Promise<void> {
    status.scanned++;

    let st: fs.Stats;
    try {
      st = await fsp.stat(abs);
    } catch {
      status.failed++;
      return;
    }
    if (st.size === 0) {
      status.skipped++;
      return;
    }
    seenPaths.add(rel);

    const ext = extOf(abs);
    const kind = kindOfFile(abs);
    if (ext === '') {
      status.skipped++;
      return;
    }

    const sha = await sha256File(abs);
    if (!sha) {
      status.failed++;
      return;
    }

    const existingByPath = getSqlite()
      .prepare(`SELECT id, thumbStatus FROM asset WHERE path=?`)
      .get(rel) as { id: string; thumbStatus: string } | undefined;

    // sha256 唯一去重
    const dup = getSqlite().prepare(`SELECT id FROM asset WHERE sha256=?`).get(sha) as
      | { id: string }
      | undefined;
    if (dup && (!existingByPath || dup.id !== existingByPath.id)) {
      status.skipped++;
      return;
    }

    const meta = await extractMeta(abs, kind);
    const now = new Date().toISOString();

    if (existingByPath) {
      // 路径已入库 → 刷新元数据并复活（文件曾被移走又放回）
      getSqlite()
        .prepare(
          `UPDATE asset SET size=?, kind=?, ext=?, width=?, height=?, durationMs=?,
             metaJson=?, exifJson=?, deleted=0, updatedAt=? WHERE id=?`,
        )
        .run(
          st.size,
          kind,
          ext,
          meta.width ?? null,
          meta.height ?? null,
          meta.durationMs,
          JSON.stringify(meta.meta ?? {}),
          JSON.stringify(meta.exif ?? {}),
          now,
          existingByPath.id,
        );
      reindexAsset(existingByPath.id);
      if (hasThumbPipeline(kind) && existingByPath.thumbStatus === 'none') {
        safeEnqueueThumb(existingByPath.id);
      }
      status.skipped++;
      return;
    }

    const id = insertAssetRow({
      kind,
      name: baseName(abs),
      ext,
      size: st.size,
      width: meta.width ?? null,
      height: meta.height ?? null,
      durationMs: meta.durationMs,
      sha256: sha,
      path: rel,
      thumbStatus: hasThumbPipeline(kind) ? 'pending' : 'none',
      exif: meta.exif ?? {},
      meta: meta.meta ?? {},
      status: 'inbox',
    });
    reindexAsset(id);
    status.added++;
    if (hasThumbPipeline(kind)) safeEnqueueThumb(id);
  }

  /** 被 mtime 跳过的子树：其下已在库的路径补进 seenPaths，避免误判为"文件消失" */
  function collectExistingPrefix(relDir: string, out: Set<string>): void {
    if (relDir === '') {
      const all = getSqlite().prepare(`SELECT path FROM asset`).all() as Array<{ path: string }>;
      for (const r of all) out.add(r.path);
      return;
    }
    const escaped = `${relDir}/`.replace(/([%_\\])/g, '\\$1');
    const rows = getSqlite()
      .prepare(`SELECT path FROM asset WHERE path LIKE ? ESCAPE '\\'`)
      .all(`${escaped}%`) as Array<{ path: string }>;
    for (const r of rows) out.add(r.path);
  }
}

/**
 * 库内文件消失 → deleted=1（不动用户文件）。
 *
 * seenPaths 覆盖本次扫描"应当看到"的全部素材路径：
 *  - full 扫描遍历整棵树，seenPaths 完整
 *  - 增量扫描跳过的子树由 collectExistingPrefix 补齐
 * 因此两种模式都只需与 seenPaths 比对。
 */
function markMissingDeleted(seen: Set<string>): void {
  const sqlite = getSqlite();
  const rows = sqlite.prepare(`SELECT id, path FROM asset WHERE deleted=0`).all() as Array<{
    id: string;
    path: string;
  }>;
  if (rows.length === 0) return;
  const now = new Date().toISOString();
  const stmt = sqlite.prepare(`UPDATE asset SET deleted=1, updatedAt=? WHERE id=?`);
  const tx = sqlite.transaction(() => {
    for (const r of rows) {
      if (!seen.has(r.path)) stmt.run(now, r.id);
    }
  });
  tx();
}

function matchAny(patterns: string[], relDir: string, name: string): boolean {
  const full = relDir ? `${relDir}/${name}` : name;
  return patterns.some((p) => {
    const clean = p.replace(/^\/+|\/+$/g, '');
    if (!clean) return true;
    if (clean.includes('*')) {
      const re = new RegExp(
        `^${clean.split('*').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`,
      );
      return re.test(name) || re.test(full);
    }
    return clean === name || clean === full || full === `${clean}/`;
  });
}

function safeEnqueueThumb(assetId: string): void {
  try {
    enqueueThumb(assetId);
  } catch {
    /* 缩略图入队失败不影响扫描 */
  }
}

async function sha256File(abs: string): Promise<string | null> {
  try {
    const hash = createHash('sha256');
    const stream = fs.createReadStream(abs, { highWaterMark: 1024 * 1024 });
    await new Promise<void>((resolve, reject) => {
      stream.on('data', (c) => hash.update(c));
      stream.on('error', reject);
      stream.on('end', () => resolve());
    });
    return hash.digest('hex');
  } catch {
    return null;
  }
}

/** ffprobe / 图片元数据解析 */
async function extractMeta(
  abs: string,
  kind: ReturnType<typeof kindOfFile>,
): Promise<{
  width?: number;
  height?: number;
  durationMs?: number;
  meta?: Record<string, unknown>;
  exif?: Record<string, unknown>;
}> {
  if (isMediaKind(kind)) {
    const p = await probe(abs);
    if (!p) return {};
    return {
      width: p.width || undefined,
      height: p.height || undefined,
      durationMs: p.durationMs,
      meta: {
        videoCodec: p.videoCodec ?? undefined,
        audioCodec: p.audioCodec ?? undefined,
        bitrate: p.bitrate || undefined,
        container: p.container ?? undefined,
      },
    };
  }
  if (kind === 'image') {
    const exif = await readImageExif(abs);
    return exif ? { exif } : {};
  }
  return {};
}

/* ---------------- 定时扫描调度 ---------------- */

let timer: NodeJS.Timeout | null = null;

export function startScheduler(intervalMin: number): void {
  stopScheduler();
  if (!intervalMin || intervalMin <= 0) return;
  timer = setInterval(() => {
    if (running) return;
    try {
      startScan({ full: false });
    } catch {
      /* ignore */
    }
  }, intervalMin * 60_000);
  timer.unref?.();
}

export function stopScheduler(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
