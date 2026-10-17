/**
 * 素材模块（契约 §素材）
 *   GET    /api/assets
 *   GET    /api/assets/:id
 *   PATCH  /api/assets/:id
 *   DELETE /api/assets/:id            （软删）
 *   POST   /api/assets/restore
 *   POST   /api/assets/batch
 *   GET    /api/assets/:id/thumb
 *   GET    /api/assets/:id/stream
 *   GET    /api/assets/:id/raw
 *   POST   /api/assets/:id/rethumb
 *   GET    /api/assets/:id/versions
 *   POST   /api/assets/:id/versions
 *   POST   /api/assets/move
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { getSqlite } from '../db/index.js';
import { reindexAsset } from '../db/fts.js';
import { ApiError, ok } from '../lib/envelope.js';
import {
  toAssetJson,
  toAssetJsonList,
  type AssetDbRow,
} from '../lib/asset-json.js';
import {
  assetIdsForFilter,
  clampLimit,
  decodeCursor,
  parseFilter,
  queryAssets,
} from '../lib/asset-query.js';
import { baseName, extOf } from '../lib/kinds.js';
import { absToRel, isInsideLibrary, relToAbs, safeRelPath } from '../lib/paths.js';
import { isKnownStatus, loadSettings } from '../lib/settings-store.js';
import { createTask, findPendingThumbTask, hasActiveTask } from '../lib/tasks.js';
import { enqueueThumb } from '../lib/thumb-queue.js';
import { thumbPath, type ThumbSize } from '../lib/thumbs.js';
import {
  ensureProxy,
  findProxy,
  isTranscoding,
  touchProxy,
} from '../lib/transcode-queue.js';
import { MIME_WEBP, mimeOf, sendFileWithRange } from '../lib/http-file.js';
import { assertTagsExist } from './tags.js';
import { ulid } from '../lib/ulid.js';

function fetchAssetRow(id: string): AssetDbRow | undefined {
  return getSqlite().prepare(`SELECT * FROM asset WHERE id=?`).get(id) as AssetDbRow | undefined;
}

function requireAssetRow(id: string): AssetDbRow {
  const row = fetchAssetRow(id);
  if (!row) throw ApiError.notFound('素材不存在');
  return row;
}

/** 原文件绝对路径（软删的素材仍可访问原文件） */
function absOf(row: AssetDbRow): string {
  const abs = relToAbs(row.path);
  if (!isInsideLibrary(abs)) throw ApiError.badRequest('素材路径非法');
  return abs;
}

export async function registerAssetRoutes(app: FastifyInstance): Promise<void> {
  /* ---------------- 列表 ---------------- */
  app.get('/api/assets', async (req) => {
    const q = req.query as Record<string, unknown>;
    const filter = parseFilter(q);
    const limit = clampLimit(q.limit);
    const offset = decodeCursor(typeof q.cursor === 'string' ? q.cursor : undefined);
    const { rows, nextCursor } = queryAssets(filter, limit, offset);
    return ok({ items: toAssetJsonList(rows), nextCursor });
  });

  /* ---------------- 单个 ---------------- */
  app.get('/api/assets/:id', async (req) => {
    const { id } = req.params as { id: string };
    return ok(toAssetJson(requireAssetRow(id)));
  });

  /* ---------------- 更新 ---------------- */
  app.patch('/api/assets/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as Record<string, unknown>;
    const row = requireAssetRow(id);

    const sets: string[] = [];
    const params: unknown[] = [];

    if (body.rating !== undefined) {
      const n = Number(body.rating);
      if (!Number.isFinite(n) || n < 0 || n > 5) throw ApiError.badRequest('rating 必须是 0-5 的数字');
      sets.push('rating=?');
      params.push(Math.round(n));
    }
    if (body.status !== undefined) {
      if (typeof body.status !== 'string' || !body.status.trim()) {
        throw ApiError.badRequest('status 必须是非空字符串');
      }
      const s = body.status.trim();
      if (!isKnownStatus(s)) throw ApiError.badRequest(`未知状态: ${s}`);
      sets.push('status=?');
      params.push(s);
    }
    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        throw ApiError.badRequest('name 必须是非空字符串');
      }
      sets.push('name=?');
      params.push(body.name.trim().slice(0, 255));
    }
    if (body.note !== undefined) {
      if (typeof body.note !== 'string') throw ApiError.badRequest('note 必须是字符串');
      sets.push('note=?');
      params.push(body.note.slice(0, 20_000));
    }
    if (sets.length === 0) throw ApiError.badRequest('没有可更新的字段');

    const now = new Date().toISOString();
    getSqlite()
      .prepare(`UPDATE asset SET ${sets.join(', ')}, updatedAt=? WHERE id=?`)
      .run(...params, now, id);
    reindexAsset(id);
    return ok(toAssetJson(requireAssetRow(id)));
  });

  /* ---------------- 软删 / 还原 ---------------- */
  app.delete('/api/assets/:id', async (req) => {
    const { id } = req.params as { id: string };
    requireAssetRow(id);
    getSqlite()
      .prepare(`UPDATE asset SET deleted=1, updatedAt=? WHERE id=?`)
      .run(new Date().toISOString(), id);
    return ok({ id });
  });

  app.post('/api/assets/restore', async (req) => {
    const body = (req.body ?? {}) as { ids?: unknown };
    if (!Array.isArray(body.ids)) throw ApiError.badRequest('ids 必须是字符串数组');
    const ids = body.ids.filter((x): x is string => typeof x === 'string');
    if (ids.length === 0) throw ApiError.badRequest('ids 不能为空');
    const sqlite = getSqlite();
    const now = new Date().toISOString();
    const stmt = sqlite.prepare(`UPDATE asset SET deleted=0, updatedAt=? WHERE id=? AND deleted=1`);
    let affected = 0;
    const tx = sqlite.transaction(() => {
      for (const id of ids) affected += stmt.run(now, id).changes;
    });
    tx();
    return ok({ affected });
  });

  /* ---------------- 批量 ---------------- */
  app.post('/api/assets/batch', async (req) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const op = body.op;
    const allowed = ['tag', 'untag', 'rating', 'status', 'delete', 'restore'];
    if (typeof op !== 'string' || !allowed.includes(op)) {
      throw ApiError.badRequest(`op 必须是 ${allowed.join(' / ')}`);
    }

    let ids: string[];
    if (body.all === true) {
      const filter = parseFilter((body.filter ?? {}) as Record<string, unknown>);
      // 回收站内的 delete/restore 需要覆盖 deleted 维度
      if (op === 'delete') filter.trash = false;
      if (op === 'restore') filter.trash = true;
      ids = assetIdsForFilter(filter);
    } else {
      if (!Array.isArray(body.ids)) throw ApiError.badRequest('ids 必须是字符串数组（或 all=true）');
      ids = body.ids.filter((x): x is string => typeof x === 'string');
      if (ids.length === 0) throw ApiError.badRequest('ids 不能为空');
    }

    const sqlite = getSqlite();
    const now = new Date().toISOString();
    let affected = 0;

    switch (op) {
      case 'tag': {
        const tagIds = Array.isArray(body.tagIds)
          ? (body.tagIds as unknown[]).filter((x): x is string => typeof x === 'string')
          : [];
        if (tagIds.length === 0) throw ApiError.badRequest('tag 操作需要 tagIds');
        const valid = assertTagsExist([...new Set(tagIds)]);
        const ins = sqlite.prepare(
          `INSERT INTO asset_tag (assetId, tagId) VALUES (?,?) ON CONFLICT DO NOTHING`,
        );
        const tx = sqlite.transaction(() => {
          for (const id of ids) {
            for (const tid of valid) ins.run(id, tid);
            affected++;
          }
        });
        tx();
        break;
      }
      case 'untag': {
        const tagIds = Array.isArray(body.tagIds)
          ? (body.tagIds as unknown[]).filter((x): x is string => typeof x === 'string')
          : [];
        if (tagIds.length === 0) throw ApiError.badRequest('untag 操作需要 tagIds');
        const del = sqlite.prepare(`DELETE FROM asset_tag WHERE assetId=? AND tagId=?`);
        const tx = sqlite.transaction(() => {
          for (const id of ids) {
            for (const tid of tagIds) del.run(id, tid);
            affected++;
          }
        });
        tx();
        break;
      }
      case 'rating': {
        const n = Number(body.rating);
        if (!Number.isFinite(n) || n < 0 || n > 5) throw ApiError.badRequest('rating 必须是 0-5');
        const upd = sqlite.prepare(`UPDATE asset SET rating=?, updatedAt=? WHERE id=?`);
        const tx = sqlite.transaction(() => {
          for (const id of ids) affected += upd.run(Math.round(n), now, id).changes;
        });
        tx();
        break;
      }
      case 'status': {
        if (typeof body.status !== 'string' || !body.status.trim()) {
          throw ApiError.badRequest('status 必须是非空字符串');
        }
        const s = body.status.trim();
        if (!isKnownStatus(s)) throw ApiError.badRequest(`未知状态: ${s}`);
        const upd = sqlite.prepare(`UPDATE asset SET status=?, updatedAt=? WHERE id=?`);
        const tx = sqlite.transaction(() => {
          for (const id of ids) affected += upd.run(s, now, id).changes;
        });
        tx();
        break;
      }
      case 'delete': {
        const upd = sqlite.prepare(`UPDATE asset SET deleted=1, updatedAt=? WHERE id=? AND deleted=0`);
        const tx = sqlite.transaction(() => {
          for (const id of ids) affected += upd.run(now, id).changes;
        });
        tx();
        break;
      }
      case 'restore': {
        const upd = sqlite.prepare(`UPDATE asset SET deleted=0, updatedAt=? WHERE id=? AND deleted=1`);
        const tx = sqlite.transaction(() => {
          for (const id of ids) affected += upd.run(now, id).changes;
        });
        tx();
        break;
      }
    }

    for (const id of ids) reindexAsset(id);
    return ok({ affected });
  });

  /* ---------------- 缩略图 ---------------- */
  app.get('/api/assets/:id/thumb', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { v?: string };
    const size: ThumbSize = q.v === '1280' ? 1280 : 320;
    const row = fetchAssetRow(id);
    if (!row) throw ApiError.notFound('素材不存在');

    const abs = thumbPath(id, size);
    const exists = fs.existsSync(abs);
    if (!exists) {
      // 排队生成，前端按契约轮询
      if (row.thumbStatus !== 'done' && row.thumbStatus !== 'failed' && !hasActiveTask('thumb', id)) {
        try {
          enqueueThumb(id);
        } catch {
          /* ignore */
        }
      }
      // 明确告知前端仍在处理中（契约：processing 时前端轮询）
      throw new ApiError('UNAVAILABLE', '缩略图处理中', 404);
    }

    const sent = await sendFileWithRange(req, reply, abs, {
      contentType: MIME_WEBP,
      cacheSeconds: 31_536_000,
    });
    if (!sent) throw ApiError.notFound('缩略图不存在');
  });

  /* ---------------- 流式播放 ---------------- */
  app.get('/api/assets/:id/stream', async (req, reply) => {
    const { id } = req.params as { id: string };
    const q = req.query as { proxy?: string };
    const wantProxy = q.proxy === '1' || q.proxy === 'true';
    const row = requireAssetRow(id);

    if (wantProxy) {
      const existing = findProxy(id);
      if (existing) {
        touchProxy(id);
        const sent = await sendFileWithRange(req, reply, existing.absPath, {
          contentType: 'video/mp4',
          cacheSeconds: 3600,
        });
        if (sent) return reply;
      } else {
        // 无代理 → 触发一次后台转码，返回 202 + { ready: false }
        const r = ensureProxy(id, row.path);
        if (r === 'pending' || isTranscoding(id)) {
          return reply.code(202).send(ok({ ready: false }));
        }
        // 转码不可用（ffmpeg 缺失/功能关闭）→ 202，前端可用 proxy=0 回退
        return reply.code(202).send(ok({ ready: false }));
      }
    }

    // 原文件（支持 Range）
    const abs = absOf(row);
    const sent = await sendFileWithRange(req, reply, abs, {
      contentType: mimeOf(abs),
      cacheSeconds: 3600,
    });
    if (!sent) throw ApiError.notFound('原文件不存在');
    return reply;
  });

  /* ---------------- 原文件 ---------------- */
  app.get('/api/assets/:id/raw', async (req, reply) => {
    const { id } = req.params as { id: string };
    const row = requireAssetRow(id);
    const abs = absOf(row);
    const sent = await sendFileWithRange(req, reply, abs, {
      contentType: mimeOf(abs),
      downloadName: `${row.name}${row.ext ? `.${row.ext}` : ''}`,
      disposition: 'inline',
      cacheSeconds: 3600,
    });
    if (!sent) throw ApiError.notFound('原文件不存在');
    return reply;
  });

  /* ---------------- 重建缩略图 ---------------- */
  app.post('/api/assets/:id/rethumb', async (req) => {
    const { id } = req.params as { id: string };
    const row = requireAssetRow(id);
    const sqlite = getSqlite();
    // 清掉旧产物，强制重生成
    sqlite.prepare(`UPDATE asset SET thumbStatus='pending', updatedAt=? WHERE id=?`).run(
      new Date().toISOString(),
      id,
    );
    await fsp
      .rm(path.join(config.thumbsDir, id), { recursive: true, force: true })
      .catch(() => undefined);
    // 结束旧的 pending/running 任务，避免新任务被去重挡掉
    sqlite
      .prepare(`UPDATE task SET state='failed', error='被重建请求取代', updatedAt=? WHERE type='thumb' AND assetId=? AND state IN ('pending','running')`)
      .run(new Date().toISOString(), id);
    const taskId = enqueueThumb(id);
    void row;
    return ok({ taskId });
  });

  /* ---------------- 版本 ---------------- */
  app.get('/api/assets/:id/versions', async (req) => {
    const { id } = req.params as { id: string };
    requireAssetRow(id);
    const rows = getSqlite()
      .prepare(
        `SELECT id, ver, size, note, path, createdAt FROM asset_version
         WHERE assetId=? ORDER BY ver ASC`,
      )
      .all(id) as Array<{
      id: string;
      ver: number;
      size: number;
      note: string;
      path: string;
      createdAt: string;
    }>;
    return ok({ items: rows });
  });

  app.post('/api/assets/:id/versions', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { path?: unknown; note?: unknown };
    if (typeof body.path !== 'string') throw ApiError.badRequest('path 必须是字符串');
    const rel = safeRelPath(body.path);
    const abs = relToAbs(rel);
    if (!fs.existsSync(abs)) throw ApiError.badRequest('目标文件不存在');
    requireAssetRow(id);

    const sqlite = getSqlite();
    const maxVer = sqlite
      .prepare(`SELECT COALESCE(MAX(ver),0) AS v FROM asset_version WHERE assetId=?`)
      .get(id) as { v: number };
    const st = await fsp.stat(abs);
    const now = new Date().toISOString();
    const ver = maxVer.v + 1;
    sqlite
      .prepare(
        `INSERT INTO asset_version (id, assetId, ver, size, note, path, createdAt) VALUES (?,?,?,?,?,?,?)`,
      )
      .run(ulid(), id, ver, st.size, typeof body.note === 'string' ? body.note : '', rel, now);
    // 主行指向最新版本
    sqlite
      .prepare(`UPDATE asset SET path=?, size=?, ext=?, name=?, thumbStatus='pending', updatedAt=? WHERE id=?`)
      .run(rel, st.size, extOf(rel), baseName(rel), now, id);
    reindexAsset(id);
    try {
      enqueueThumb(id);
    } catch {
      /* ignore */
    }
    return ok({ id, ver });
  });

  /* ---------------- 库内移动 ---------------- */
  app.post('/api/assets/move', async (req) => {
    const body = (req.body ?? {}) as { ids?: unknown; toDir?: unknown };
    if (!Array.isArray(body.ids)) throw ApiError.badRequest('ids 必须是字符串数组');
    if (typeof body.toDir !== 'string') throw ApiError.badRequest('toDir 必须是字符串');
    const ids = body.ids.filter((x): x is string => typeof x === 'string');
    if (ids.length === 0) throw ApiError.badRequest('ids 不能为空');
    const toDirRel = safeRelPath(body.toDir);
    const toDirAbs = relToAbs(toDirRel);
    await fsp.mkdir(toDirAbs, { recursive: true });

    const sqlite = getSqlite();
    const now = new Date().toISOString();
    let affected = 0;

    for (const id of ids) {
      const row = fetchAssetRow(id);
      if (!row) throw ApiError.notFound(`素材不存在: ${id}`);
      const fromAbs = absOf(row);
      if (!fs.existsSync(fromAbs)) throw ApiError.badRequest('源文件不存在，无法移动');
      // 目标文件同名时加序号避免覆盖
      let targetName = `${row.name}${row.ext ? `.${row.ext}` : ''}`;
      let targetAbs = path.join(toDirAbs, targetName);
      let n = 1;
      while (fs.existsSync(targetAbs) && path.resolve(targetAbs) !== path.resolve(fromAbs)) {
        targetName = `${row.name}_${n}${row.ext ? `.${row.ext}` : ''}`;
        targetAbs = path.join(toDirAbs, targetName);
        n++;
      }
      if (path.resolve(targetAbs) === path.resolve(fromAbs)) {
        affected++;
        continue;
      }

      try {
        await fsp.rename(fromAbs, targetAbs);
      } catch {
        // 跨分区 → copy + unlink 降级
        await fsp.copyFile(fromAbs, targetAbs);
        await fsp.rm(fromAbs, { force: true });
      }

      const newRel = absToRel(targetAbs);
      sqlite
        .prepare(
          `UPDATE asset SET path=?, name=?, ext=?, updatedAt=? WHERE id=?`,
        )
        .run(newRel, baseName(targetAbs), extOf(targetAbs), now, id);
      // 版本表里的路径同步更新（按旧路径精确替换）
      sqlite.prepare(`UPDATE asset_version SET path=? WHERE assetId=? AND path=?`).run(newRel, id, row.path);
      affected++;
    }

    for (const id of ids) reindexAsset(id);
    return ok({ affected, toDir: toDirRel });
  });
}

export { fetchAssetRow, requireAssetRow, absOf };
