/**
 * 缩略图管线：p-queue 并发 1，后台串行处理，失败不阻塞。
 * 状态回写 asset.thumbStatus（pending → done/failed）。
 */
import PQueue from 'p-queue';
import fs from 'node:fs';
import { getSqlite } from '../db/index.js';
import { reindexAsset } from '../db/fts.js';
import { loadSettings } from './settings-store.js';
import { kindOfExt, type AssetKind } from './kinds.js';
import { relToAbs } from './paths.js';
import { createTask, finishTask, hasActiveTask, updateTask } from './tasks.js';
import {
  makeAudioThumbs,
  makeFontThumb,
  makeImageThumbs,
  makePdfThumb,
  makeVideoThumbs,
  readImageExif,
  writePlaceholder,
} from './thumbs.js';

const queue = new PQueue({ concurrency: 1 });

export function queueStats(): { size: number; pending: number } {
  return { size: queue.size, pending: queue.pending };
}

/** 素材是否已有未结束的缩略图任务 */
export function hasPendingThumb(assetId: string): boolean {
  return hasActiveTask('thumb', assetId);
}

export interface EnqueueOpts {
  /** 是否回写尺寸/exif 等元数据 */
  withMeta?: boolean;
}

/**
 * 入队一个素材的缩略图任务。返回 taskId。
 * 已存在 pending/running 的同素材任务则直接返回该任务 id。
 */
export function enqueueThumb(assetId: string, opts: EnqueueOpts = {}): string {
  const sqlite = getSqlite();
  const row = sqlite.prepare(`SELECT id, path, name, ext, kind FROM asset WHERE id = ?`).get(assetId) as
    | { id: string; path: string; name: string; ext: string; kind: string }
    | undefined;
  if (!row) throw new Error(`素材不存在: ${assetId}`);

  const existing = sqlite
    .prepare(
      `SELECT id FROM task WHERE type='thumb' AND ref=? AND state IN ('pending','running') LIMIT 1`,
    )
    .get(assetId) as { id: string } | undefined;
  if (existing) return existing.id;

  const taskId = createTask({
    type: 'thumb',
    title: `生成缩略图 ${row.name}`,
    detail: row.path,
    assetId,
    ref: assetId,
    state: 'pending',
    progress: 0,
  });

  setThumbStatus(assetId, 'pending');

  void queue.add(async () => {
    updateTask(taskId, { state: 'running', progress: 10 });
    try {
      await processOne(assetId, row.kind as AssetKind, row.ext, row.path, opts.withMeta ?? true);
      finishTask(taskId, 'done');
      setThumbStatus(assetId, 'done');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      finishTask(taskId, 'failed', undefined, msg);
      setThumbStatus(assetId, 'failed');
      try {
        await writePlaceholder(assetId, [320, 1280]);
        // 占位图生成成功仍算 done，前端不至于一直轮询
        setThumbStatus(assetId, 'done');
        finishTask(taskId, 'done', '已生成占位图');
      } catch {
        /* ignore */
      }
    }
  });

  return taskId;
}

function setThumbStatus(assetId: string, status: 'none' | 'pending' | 'done' | 'failed'): void {
  getSqlite()
    .prepare(`UPDATE asset SET thumbStatus=?, updatedAt=? WHERE id=?`)
    .run(status, new Date().toISOString(), assetId);
}

async function processOne(
  assetId: string,
  kind: AssetKind,
  ext: string,
  relPath: string,
  withMeta: boolean,
): Promise<void> {
  const abs = relToAbs(relPath);
  if (!fs.existsSync(abs)) throw new Error('源文件不存在');
  const settings = loadSettings();
  const quality = settings.thumbQuality;

  let meta: Record<string, unknown> = {};
  let dims: { width: number; height: number } | null = null;

  switch (kind) {
    case 'image': {
      if (withMeta) {
        const exif = await readImageExif(abs);
        if (exif) meta.exif = exif;
      }
      dims = await makeImageThumbs(assetId, abs, quality);
      if (!dims) throw new Error('图片缩略图生成失败');
      if (withMeta) meta.width = dims.width;
      if (withMeta) meta.height = dims.height;
      break;
    }
    case 'video': {
      const made = await makeVideoThumbs(assetId, abs, quality, false);
      if (!made) throw new Error('视频抽帧失败（ffmpeg 不可用？）');
      break;
    }
    case 'audio': {
      const ok = await makeAudioThumbs(assetId, abs, quality);
      if (!ok) throw new Error('音频波形生成失败（ffmpeg 不可用？）');
      break;
    }
    case 'font': {
      const ok = await makeFontThumb(assetId, abs, quality);
      if (!ok) throw new Error('字体样张生成失败');
      break;
    }
    case 'doc': {
      if (ext === 'pdf') {
        const ok = await makePdfThumb(assetId, abs, quality);
        if (!ok) throw new Error('PDF 缩略图生成失败');
      } else {
        const ok = await writePlaceholder(assetId, [320, 1280]);
        if (!ok) throw new Error('文档缩略图生成失败');
      }
      break;
    }
    case 'psd': {
      // PSD/PSB 走 sharp（部分可读），失败占位
      const d = await makeImageThumbs(assetId, abs, quality);
      if (!d) {
        const ok = await writePlaceholder(assetId, [320, 1280]);
        if (!ok) throw new Error('PSD 缩略图生成失败');
      }
      break;
    }
    default: {
      const ok = await writePlaceholder(assetId, [320, 1280]);
      if (!ok) throw new Error('占位图生成失败');
      break;
    }
  }

  if (withMeta) {
    if (dims && kind !== 'image') {
      // 视频/图片尺寸来自 ffprobe/metadata，写回便于筛选
      updateDimensions(assetId, dims.width, dims.height);
    }
    if (Object.keys(meta).length > 0) {
      mergeMeta(assetId, meta);
    }
  }
  reindexAsset(assetId);
}

function updateDimensions(assetId: string, width: number, height: number): void {
  if (!width || !height) return;
  getSqlite()
    .prepare(`UPDATE asset SET width=?, height=?, updatedAt=? WHERE id=? AND (width IS NULL OR width=0)`)
    .run(width, height, new Date().toISOString(), assetId);
}

function mergeMeta(assetId: string, patch: Record<string, unknown>): void {
  const sqlite = getSqlite();
  const row = sqlite.prepare(`SELECT metaJson, exifJson FROM asset WHERE id=?`).get(assetId) as
    | { metaJson: string | null; exifJson: string | null }
    | undefined;
  if (!row) return;
  let meta: Record<string, unknown> = {};
  let exif: Record<string, unknown> = {};
  try {
    meta = row.metaJson ? (JSON.parse(row.metaJson) as Record<string, unknown>) : {};
  } catch { /* ignore */ }
  try {
    exif = row.exifJson ? (JSON.parse(row.exifJson) as Record<string, unknown>) : {};
  } catch { /* ignore */ }

  const isExif = (k: string) => ['camera', 'shotAt', 'focalLength', 'iso', 'gps', 'orientation'].includes(k);
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === null) continue;
    if (isExif(k)) exif[k] = v;
    else meta[k] = v;
  }
  sqlite
    .prepare(`UPDATE asset SET metaJson=?, exifJson=?, updatedAt=? WHERE id=?`)
    .run(JSON.stringify(meta), JSON.stringify(exif), new Date().toISOString(), assetId);
}

/** 等待队列清空（测试/关停用） */
export async function drainThumbs(): Promise<void> {
  await queue.onIdle();
}

export function kindFromExt(ext: string): AssetKind {
  return kindOfExt(ext);
}
