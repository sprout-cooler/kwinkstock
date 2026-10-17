/**
 * 智能文件夹（契约 §智能文件夹）
 *   GET    /api/smart-folders   → { items: [{ id, name, query, icon, createdAt, count }] }
 *   POST   /api/smart-folders
 *   PATCH  /api/smart-folders/:id
 *   DELETE /api/smart-folders/:id
 *
 * query = 列表筛选参数去掉 limit/cursor 的子集，count 用该 query 实时统计。
 */
import type { FastifyInstance } from 'fastify';
import { getSqlite } from '../db/index.js';
import { ApiError, ok } from '../lib/envelope.js';
import { countAssets, parseFilter, type AssetFilter } from '../lib/asset-query.js';
import { isAssetKind } from '../lib/kinds.js';
import { ulid } from '../lib/ulid.js';

export interface SmartFolderJson {
  id: string;
  name: string;
  query: Record<string, unknown>;
  icon: string | null;
  createdAt: string;
  count: number;
}

interface SmartFolderRow {
  id: string;
  name: string;
  queryJson: string;
  icon: string | null;
  createdAt: string;
}

/** 校验并归一化 query（白名单字段 + 类型） */
export function normalizeQuery(input: unknown): Record<string, unknown> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw ApiError.badRequest('query 必须是对象');
  }
  const raw = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  if (raw.kind !== undefined) {
    if (typeof raw.kind !== 'string' || !isAssetKind(raw.kind)) {
      throw ApiError.badRequest('query.kind 非法');
    }
    out.kind = raw.kind;
  }
  for (const k of ['tag', 'excludeTag', 'status', 'q', 'from', 'to', 'source', 'sort', 'order'] as const) {
    if (raw[k] !== undefined && raw[k] !== '') {
      if (typeof raw[k] !== 'string') throw ApiError.badRequest(`query.${k} 必须是字符串`);
      out[k] = (raw[k] as string).slice(0, 512);
    }
  }
  for (const k of ['ratingMin', 'minWidth', 'minHeight', 'minDurationMs', 'maxDurationMs'] as const) {
    if (raw[k] !== undefined && raw[k] !== '') {
      const n = Number(raw[k]);
      if (!Number.isFinite(n)) throw ApiError.badRequest(`query.${k} 必须是数字`);
      out[k] = Math.round(n);
    }
  }
  if (raw.trash !== undefined) out.trash = Boolean(raw.trash);
  // 明确丢弃 limit / cursor（契约：query 不含这两个）
  return out;
}

function toJson(row: SmartFolderRow): SmartFolderJson {
  let query: Record<string, unknown> = {};
  try {
    query = JSON.parse(row.queryJson) as Record<string, unknown>;
  } catch {
    query = {};
  }
  let count = 0;
  try {
    count = countAssets(parseFilter(query));
  } catch {
    count = 0;
  }
  return {
    id: row.id,
    name: row.name,
    query,
    icon: row.icon,
    createdAt: row.createdAt,
    count,
  };
}

export function listSmartFolders(): SmartFolderJson[] {
  const rows = getSqlite()
    .prepare(`SELECT * FROM smart_folder ORDER BY createdAt ASC`)
    .all() as SmartFolderRow[];
  return rows.map(toJson);
}

export function registerSmartFolderRoutes(app: FastifyInstance): void {
  app.get('/api/smart-folders', async () => ok({ items: listSmartFolders() }));

  app.post('/api/smart-folders', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; query?: unknown; icon?: unknown };
    if (typeof body.name !== 'string' || !body.name.trim()) {
      throw ApiError.badRequest('name 必须是非空字符串');
    }
    const query = normalizeQuery(body.query ?? {});
    const icon = typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim().slice(0, 64) : null;
    const id = ulid();
    const now = new Date().toISOString();
    getSqlite()
      .prepare(`INSERT INTO smart_folder (id, name, queryJson, icon, createdAt) VALUES (?,?,?,?,?)`)
      .run(id, body.name.trim().slice(0, 120), JSON.stringify(query), icon, now);
    const row = getSqlite().prepare(`SELECT * FROM smart_folder WHERE id=?`).get(id) as SmartFolderRow;
    return reply.code(201).send(ok(toJson(row)));
  });

  app.patch('/api/smart-folders/:id', async (req) => {
    const { id } = req.params as { id: string };
    const sqlite = getSqlite();
    const cur = sqlite.prepare(`SELECT * FROM smart_folder WHERE id=?`).get(id) as SmartFolderRow | undefined;
    if (!cur) throw ApiError.notFound('智能文件夹不存在');
    const body = (req.body ?? {}) as { name?: unknown; query?: unknown; icon?: unknown };

    const name = body.name === undefined ? cur.name : (typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 120) : (() => { throw ApiError.badRequest('name 必须是非空字符串'); })());
    const queryJson = body.query === undefined ? cur.queryJson : JSON.stringify(normalizeQuery(body.query));
    const icon = body.icon === undefined ? cur.icon : (typeof body.icon === 'string' && body.icon.trim() ? body.icon.trim().slice(0, 64) : null);

    sqlite.prepare(`UPDATE smart_folder SET name=?, queryJson=?, icon=? WHERE id=?`).run(name, queryJson, icon, id);
    const row = sqlite.prepare(`SELECT * FROM smart_folder WHERE id=?`).get(id) as SmartFolderRow;
    return ok(toJson(row));
  });

  app.delete('/api/smart-folders/:id', async (req) => {
    const { id } = req.params as { id: string };
    const info = getSqlite().prepare(`DELETE FROM smart_folder WHERE id=?`).run(id);
    if (info.changes === 0) throw ApiError.notFound('智能文件夹不存在');
    return ok({ id });
  });
}

export type { AssetFilter };
