/**
 * 按需视频转码代理：
 *  - `stream?proxy=1` 且无代理 → 触发一次后台转码（队列并发 1），返回 202
 *  - 产出到 DATA_DIR/proxy/<assetId>.mp4，DB 记录大小与 LRU 时间
 *  - 超过 proxyMaxGb 时按 lastUsedAt 淘汰最旧的
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import PQueue from 'p-queue';
import { config } from '../config.js';
import { getSqlite } from '../db/index.js';
import { transcodeToMp4 } from './ffmpeg.js';
import { relToAbs, absToRel } from './paths.js';
import { loadSettings } from './settings-store.js';
import { createTask, finishTask, updateTask } from './tasks.js';
import { ulid } from './ulid.js';

const queue = new PQueue({ concurrency: 1 });

/** 内存态：正在转码的 assetId → taskId */
const inflight = new Map<string, string>();

export interface ProxyRecord {
  assetId: string;
  /** 代理文件绝对路径 */
  absPath: string;
  bytes: number;
}

export function proxyAbsPath(assetId: string): string {
  return path.join(config.proxyDir, `${assetId}.mp4`);
}

/** 查代理记录，文件不存在则视为无代理并清记录 */
export function findProxy(assetId: string): ProxyRecord | null {
  const abs = proxyAbsPath(assetId);
  try {
    if (!fs.existsSync(abs)) {
      getSqlite().prepare(`DELETE FROM proxy_file WHERE assetId=?`).run(assetId);
      return null;
    }
  } catch {
    return null;
  }
  const row = getSqlite().prepare(`SELECT path, bytes FROM proxy_file WHERE assetId=?`).get(assetId) as
    | { path: string; bytes: number }
    | undefined;
  return row ? { assetId, absPath: abs, bytes: row.bytes } : null;
}

/** 记录访问时间（LRU） */
export function touchProxy(assetId: string): void {
  getSqlite()
    .prepare(`UPDATE proxy_file SET lastUsedAt=? WHERE assetId=?`)
    .run(new Date().toISOString(), assetId);
}

export function isTranscoding(assetId: string): boolean {
  return inflight.has(assetId);
}

export function transcodeTaskId(assetId: string): string | null {
  return inflight.get(assetId) ?? null;
}

/**
 * 请求转码代理：已有则返回；正在转码返回 inflight；否则入队。
 * @returns null 表示不可用（ffmpeg 缺失 / 非视频 / 代理功能关闭）
 */
export function ensureProxy(assetId: string, srcRelPath: string): ProxyRecord | 'pending' | null {
  const existing = findProxy(assetId);
  if (existing) {
    touchProxy(assetId);
    return existing;
  }
  const cur = inflight.get(assetId);
  if (cur) return 'pending';

  const settings = loadSettings();
  if (!settings.transcode.enabled) return null;

  const srcAbs = relToAbs(srcRelPath);
  if (!fs.existsSync(srcAbs)) return null;

  const taskId = createTask({
    type: 'transcode',
    title: `生成转码代理 ${path.basename(srcRelPath)}`,
    detail: srcRelPath,
    assetId,
    ref: assetId,
    state: 'pending',
  });
  inflight.set(assetId, taskId);

  void queue.add(async () => {
    updateTask(taskId, { state: 'running', progress: 20 });
    const destAbs = proxyAbsPath(assetId);
    const tmpAbs = `${destAbs}.part`;
    try {
      const ok = await transcodeToMp4(srcAbs, tmpAbs, {
        maxHeight: settings.transcode.maxHeight,
        crf: settings.transcode.crf,
      });
      if (!ok) throw new Error('ffmpeg 转码失败');
      const st = await fsp.stat(tmpAbs);
      if (st.size === 0) throw new Error('转码产物为空');
      await fsp.rename(tmpAbs, destAbs);
      updateTask(taskId, { progress: 90 });
      registerProxy(assetId, destAbs, st.size);
      finishTask(taskId, 'done');
    } catch (err) {
      await fsp.rm(tmpAbs, { force: true }).catch(() => undefined);
      finishTask(taskId, 'failed', undefined, err instanceof Error ? err.message : String(err));
    } finally {
      inflight.delete(assetId);
      void enforceQuota();
    }
  });

  return 'pending';
}

function registerProxy(assetId: string, absPath: string, bytes: number): void {
  const now = new Date().toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO proxy_file (id, assetId, path, bytes, createdAt, lastUsedAt)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(assetId) DO UPDATE SET path=excluded.path, bytes=excluded.bytes, lastUsedAt=excluded.lastUsedAt`,
    )
    .run(ulid(), assetId, absToRel(absPath), bytes, now, now);
}

/** 超过 proxyMaxGb 时按 lastUsedAt 淘汰（至少保留 1 个） */
export async function enforceQuota(): Promise<number> {
  const { proxyMaxGb } = loadSettings();
  const maxBytes = Math.floor(proxyMaxGb * 1024 * 1024 * 1024);
  const sqlite = getSqlite();
  const rows = sqlite
    .prepare(`SELECT assetId, path, bytes FROM proxy_file ORDER BY lastUsedAt ASC`)
    .all() as Array<{ assetId: string; path: string; bytes: number }>;
  let total = rows.reduce((s, r) => s + r.bytes, 0);
  if (total <= maxBytes) return 0;

  let removed = 0;
  for (const r of rows) {
    if (total <= maxBytes) break;
    // 不要删正在转码中的
    if (inflight.has(r.assetId)) continue;
    const abs = proxyAbsPath(r.assetId);
    try {
      await fsp.rm(abs, { force: true });
    } catch {
      /* ignore */
    }
    sqlite.prepare(`DELETE FROM proxy_file WHERE assetId=?`).run(r.assetId);
    total -= r.bytes;
    removed++;
  }
  return removed;
}

/** 手工触发重试（任务中心用） */
export function retryTranscode(assetId: string, srcRelPath: string): string | null {
  getSqlite().prepare(`DELETE FROM proxy_file WHERE assetId=?`).run(assetId);
  const res = ensureProxy(assetId, srcRelPath);
  if (res === null) return null;
  return res === 'pending' ? transcodeTaskId(assetId) : null;
}

export async function drainTranscodes(): Promise<void> {
  await queue.onIdle();
}
