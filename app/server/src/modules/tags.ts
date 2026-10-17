/**
 * 标签 CRUD + 素材标签挂载（契约 §标签）
 *   GET    /api/tags
 *   POST   /api/tags
 *   PATCH  /api/tags/:id
 *   DELETE /api/tags/:id
 *   POST   /api/assets/:id/tags
 *   DELETE /api/assets/:id/tags/:tagId
 */
import type { FastifyInstance } from 'fastify';
import { getSqlite } from '../db/index.js';
import { rebuildFts, reindexAsset } from '../db/fts.js';
import { ApiError, ok } from '../lib/envelope.js';
import { ulid } from '../lib/ulid.js';

export interface TagJson {
  id: string;
  name: string;
  color: string;
}

export interface TagWithCount extends TagJson {
  count: number;
}

const COLOR_RE = /^#[0-9a-fA-F]{3,8}$/;

function validateName(name: unknown): string {
  if (typeof name !== 'string') throw ApiError.badRequest('name 必须是字符串');
  const trimmed = name.trim();
  if (trimmed.length === 0) throw ApiError.badRequest('name 不能为空');
  if (trimmed.length > 64) throw ApiError.badRequest('name 过长（最多 64 字符）');
  return trimmed;
}

function validateColor(color: unknown, dflt = '#4f8cff'): string {
  if (color === undefined || color === null || color === '') return dflt;
  if (typeof color !== 'string' || !COLOR_RE.test(color)) {
    throw ApiError.badRequest('color 必须是 #rgb / #rrggbb / #rrggbbaa 形式');
  }
  return color;
}

export function listTags(onlyActive = true): TagWithCount[] {
  const sql = onlyActive
    ? `SELECT t.id AS id, t.name AS name, t.color AS color,
              (SELECT COUNT(*) FROM asset_tag at JOIN asset a ON a.id = at.assetId
                WHERE at.tagId = t.id AND a.deleted = 0) AS count
       FROM tag t ORDER BY count DESC, t.name ASC`
    : `SELECT t.id AS id, t.name AS name, t.color AS color, 0 AS count FROM tag t ORDER BY t.name ASC`;
  return getSqlite().prepare(sql).all() as TagWithCount[];
}

export function getTag(id: string): TagJson | null {
  const r = getSqlite().prepare(`SELECT id, name, color FROM tag WHERE id=?`).get(id) as TagJson | undefined;
  return r ?? null;
}

export function createTag(name: string, color?: string): TagJson {
  const n = validateName(name);
  const c = validateColor(color);
  const sqlite = getSqlite();
  const dup = sqlite.prepare(`SELECT id FROM tag WHERE name=?`).get(n);
  if (dup) throw ApiError.conflict(`标签已存在: ${n}`);
  const id = ulid();
  try {
    sqlite
      .prepare(`INSERT INTO tag (id, name, color, createdAt) VALUES (?,?,?,?)`)
      .run(id, n, c, new Date().toISOString());
  } catch (e) {
    if (String(e).includes('UNIQUE')) throw ApiError.conflict(`标签已存在: ${n}`);
    throw e;
  }
  return { id, name: n, color: c };
}

export function updateTag(id: string, patch: { name?: unknown; color?: unknown }): TagJson {
  const cur = getTag(id);
  if (!cur) throw ApiError.notFound('标签不存在');
  const name = patch.name === undefined ? cur.name : validateName(patch.name);
  const color = patch.color === undefined ? cur.color : validateColor(patch.color);
  if (name !== cur.name) {
    const dup = getSqlite().prepare(`SELECT id FROM tag WHERE name=? AND id<>?`).get(name, id);
    if (dup) throw ApiError.conflict(`标签已存在: ${name}`);
  }
  getSqlite().prepare(`UPDATE tag SET name=?, color=? WHERE id=?`).run(name, color, id);
  if (name !== cur.name) {
    // 标签名进 FTS，需重建（tagNames 由聚合计算）
    rebuildFts();
  }
  return { id, name, color };
}

/** 删除标签（不删素材，仅解绑） */
export function deleteTag(id: string): { id: string } {
  const cur = getTag(id);
  if (!cur) throw ApiError.notFound('标签不存在');
  const sqlite = getSqlite();
  sqlite.prepare(`DELETE FROM asset_tag WHERE tagId=?`).run(id);
  sqlite.prepare(`DELETE FROM tag WHERE id=?`).run(id);
  if (cur) rebuildFts();
  return { id };
}

/** 校验 tagIds 全部存在，返回实际存在的 id 列表 */
export function assertTagsExist(tagIds: string[]): string[] {
  if (tagIds.length === 0) return [];
  const sqlite = getSqlite();
  const found: string[] = [];
  for (const tid of tagIds) {
    const r = sqlite.prepare(`SELECT id FROM tag WHERE id=?`).get(tid);
    if (!r) throw ApiError.badRequest(`标签不存在: ${tid}`);
    found.push(tid);
  }
  return found;
}

/** 追加标签到素材 */
export function addTagsToAsset(assetId: string, tagIds: string[]): { tagIds: string[] } {
  const exists = getSqlite().prepare(`SELECT id FROM asset WHERE id=?`).get(assetId);
  if (!exists) throw ApiError.notFound('素材不存在');
  const ids = assertTagsExist([...new Set(tagIds)]);
  const sqlite = getSqlite();
  const stmt = sqlite.prepare(
    `INSERT INTO asset_tag (assetId, tagId) VALUES (?,?)
     ON CONFLICT(assetId, tagId) DO NOTHING`,
  );
  const tx = sqlite.transaction(() => {
    for (const tid of ids) stmt.run(assetId, tid);
  });
  tx();
  reindexAsset(assetId);
  touchAsset(assetId);
  return { tagIds: ids };
}

/** 移除单个标签 */
export function removeTagFromAsset(assetId: string, tagId: string): { id: string } {
  const sqlite = getSqlite();
  const info = sqlite
    .prepare(`DELETE FROM asset_tag WHERE assetId=? AND tagId=?`)
    .run(assetId, tagId);
  if (info.changes === 0) {
    const asset = sqlite.prepare(`SELECT id FROM asset WHERE id=?`).get(assetId);
    if (!asset) throw ApiError.notFound('素材不存在');
  }
  reindexAsset(assetId);
  touchAsset(assetId);
  return { id: assetId };
}

function touchAsset(assetId: string): void {
  getSqlite().prepare(`UPDATE asset SET updatedAt=? WHERE id=?`).run(new Date().toISOString(), assetId);
}

export function registerTagRoutes(app: FastifyInstance): void {
  app.get('/api/tags', async () => ok({ items: listTags() }));

  app.post('/api/tags', async (req, reply) => {
    const body = (req.body ?? {}) as { name?: unknown; color?: unknown };
    const tag = createTag(body.name as string, body.color as string | undefined);
    return reply.code(201).send(ok(tag));
  });

  app.patch('/api/tags/:id', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { name?: unknown; color?: unknown };
    return ok(updateTag(id, body));
  });

  app.delete('/api/tags/:id', async (req) => {
    const { id } = req.params as { id: string };
    return ok(deleteTag(id));
  });

  app.post('/api/assets/:id/tags', async (req) => {
    const { id } = req.params as { id: string };
    const body = (req.body ?? {}) as { tagIds?: unknown };
    if (!Array.isArray(body.tagIds)) throw ApiError.badRequest('tagIds 必须是字符串数组');
    const ids = body.tagIds.filter((x): x is string => typeof x === 'string');
    return ok(addTagsToAsset(id, ids));
  });

  app.delete('/api/assets/:id/tags/:tagId', async (req) => {
    const { id, tagId } = req.params as { id: string; tagId: string };
    return ok(removeTagFromAsset(id, tagId));
  });
}
