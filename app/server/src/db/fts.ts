/**
 * FTS5 全文检索支持。
 *
 * - 支持 FTS5：`asset_fts(name, note, tagNames)` contentless 虚表 + 触发器同步 name/note。
 *   tagNames 变化（打标签/改标签名）时由本模块显式 `reindexAsset` 重写该行。
 * - 不支持 FTS5：降级为 `name LIKE ? OR note LIKE ?`（标签名走 asset_tag JOIN 匹配）。
 */
import { getSqlite, hasFts5 } from './index.js';

/** 把用户输入的 q 转成安全的 FTS5 MATCH 表达式（多词 AND） */
export function buildMatchExpr(q: string): string | null {
  const terms = q
    .replace(/[^\p{L}\p{N}_\-\s]/gu, ' ')
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 16);
  if (terms.length === 0) return null;
  return terms.map((t) => `"${t.replace(/"/g, '""')}"*`).join(' AND ');
}

/** LIKE 兜底：把 q 拆成 term 数组 */
export function likeTerms(q: string): string[] {
  return q
    .split(/\s+/)
    .map((t) => t.trim())
    .filter(Boolean)
    .slice(0, 8);
}

/**
 * 构造检索子查询（返回 asset.id 列表，可直接用于 IN (...)）。
 * - FTS5：`SELECT rowid_to_id ... FROM asset_fts JOIN asset ON asset.rowid = asset_fts.rowid`
 * - 降级：`SELECT id FROM asset WHERE (name LIKE ? OR note LIKE ?)` + 标签名匹配
 */
export function buildSearchSubquery(q: string): { sql: string; params: unknown[] } | null {
  const trimmed = q.trim();
  if (!trimmed) return null;

  if (hasFts5()) {
    const match = buildMatchExpr(trimmed);
    if (!match) return null;
    return {
      sql: `SELECT a.id AS id FROM asset a
            JOIN asset_fts f ON f.rowid = a.rowid
            WHERE asset_fts MATCH ?`,
      params: [match],
    };
  }

  const terms = likeTerms(trimmed);
  if (terms.length === 0) return null;
  const clauses: string[] = [];
  const params: unknown[] = [];
  for (const t of terms) {
    clauses.push(`(a.name LIKE ? ESCAPE '\\' OR a.note LIKE ? ESCAPE '\\')`);
    params.push(`%${escapeLike(t)}%`, `%${escapeLike(t)}%`);
  }
  // 标签名命中也算
  clauses.push(`EXISTS (
      SELECT 1 FROM asset_tag at2 JOIN tag tg ON tg.id = at2.tagId
      WHERE at2.assetId = a.id AND (${terms.map(() => `tg.name LIKE ? ESCAPE '\\'`).join(' OR ')})
    )`);
  for (const t of terms) params.push(`%${escapeLike(t)}%`);

  return { sql: `SELECT a.id AS id FROM asset a WHERE ${clauses.join(' AND ')}`, params };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (m) => `\\${m}`);
}

/**
 * 重写某素材在 FTS 表中的索引行（含聚合后的标签名）。
 * 无 FTS5 时是 no-op。
 */
export function reindexAsset(assetId: string): void {
  if (!hasFts5()) return;
  const sqlite = getSqlite();
  const row = sqlite
    .prepare(`SELECT rowid AS rid, name, note FROM asset WHERE id = ?`)
    .get(assetId) as { rid: number; name: string; note: string } | undefined;
  if (!row) {
    // 素材已删除：清掉残留索引行
    try {
      sqlite.prepare(`INSERT INTO asset_fts(asset_fts) VALUES('delete-all')`).run();
    } catch {
      /* ignore */
    }
    return;
  }
  const tagNames = (
    sqlite
      .prepare(
        `SELECT t.name AS name FROM asset_tag at JOIN tag t ON t.id = at.tagId
         WHERE at.assetId = ? ORDER BY t.name`,
      )
      .all(assetId) as Array<{ name: string }>
  )
    .map((r) => r.name)
    .join(' ');

  const del = sqlite.prepare(
    `INSERT INTO asset_fts(asset_fts, rowid, name, note, tagNames)
     VALUES ('delete', ?, ?, ?, ?)`,
  );
  const ins = sqlite.prepare(
    `INSERT INTO asset_fts(rowid, name, note, tagNames) VALUES (?, ?, ?, ?)`,
  );
  const old = sqlite.prepare(`SELECT name, note, tagNames FROM asset_fts WHERE rowid = ?`).get(row.rid) as
    | { name: string; note: string; tagNames: string }
    | undefined;
  if (old) del.run(row.rid, old.name, old.note, old.tagNames);
  ins.run(row.rid, row.name, row.note ?? '', tagNames);
}

/** 全量重建 FTS（标签名变更后调用） */
export function rebuildFts(): void {
  if (!hasFts5()) return;
  const sqlite = getSqlite();
  sqlite.exec(`INSERT INTO asset_fts(asset_fts) VALUES('delete-all')`);
  const ids = sqlite.prepare(`SELECT id FROM asset`).all() as Array<{ id: string }>;
  for (const r of ids) reindexAsset(r.id);
}
