/**
 * 列表筛选参数 → SQL 条件（assets 列表 / 智能文件夹 / batch all+filter 共用）。
 *
 * 契约 §素材「列表筛选参数」：
 *   kind, tag(逗号,多标签 AND), excludeTag, ratingMin, status, q(FTS),
 *   minWidth, minHeight, minDurationMs, maxDurationMs, from, to,
 *   source(是否有来源), trash=1, sort, order, limit, cursor
 */
import { getSqlite } from '../db/index.js';
import { buildSearchSubquery } from '../db/fts.js';
import { isAssetKind, type AssetKind } from './kinds.js';
import { getMeta, setMeta } from './settings-store.js';

export interface AssetFilter {
  kind?: AssetKind;
  tag?: string;
  excludeTag?: string;
  ratingMin?: number;
  status?: string;
  q?: string;
  minWidth?: number;
  minHeight?: number;
  minDurationMs?: number;
  maxDurationMs?: number;
  from?: string;
  to?: string;
  source?: string;
  trash?: boolean;
  sort?: 'importedAt' | 'updatedAt' | 'name' | 'rating' | 'size';
  order?: 'asc' | 'desc';
}

const SORT_COLUMNS: Record<NonNullable<AssetFilter['sort']>, string> = {
  importedAt: 'a.importedAt',
  updatedAt: 'a.updatedAt',
  name: 'a.name',
  rating: 'a.rating',
  size: 'a.size',
};

export interface BuiltQuery {
  sql: string;
  params: unknown[];
}

function toInt(v: unknown): number | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const n = Number.parseInt(String(v), 10);
  return Number.isFinite(n) ? n : undefined;
}

function toBool(v: unknown): boolean | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  const s = String(v).toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes') return true;
  if (s === '0' || s === 'false' || s === 'no') return false;
  return undefined;
}

/** 从 query/body 对象解析出 AssetFilter（宽容解析，非法值忽略） */
export function parseFilter(raw: Record<string, unknown>): AssetFilter {
  const f: AssetFilter = {};
  const kind = raw.kind;
  if (typeof kind === 'string' && isAssetKind(kind)) f.kind = kind;

  if (typeof raw.tag === 'string' && raw.tag.trim()) f.tag = raw.tag;
  if (typeof raw.excludeTag === 'string' && raw.excludeTag.trim()) f.excludeTag = raw.excludeTag;

  const ratingMin = toInt(raw.ratingMin);
  if (ratingMin !== undefined) f.ratingMin = ratingMin;

  if (typeof raw.status === 'string' && raw.status.trim()) f.status = raw.status;
  if (typeof raw.q === 'string' && raw.q.trim()) f.q = raw.q;

  const minWidth = toInt(raw.minWidth);
  if (minWidth !== undefined) f.minWidth = minWidth;
  const minHeight = toInt(raw.minHeight);
  if (minHeight !== undefined) f.minHeight = minHeight;
  const minDur = toInt(raw.minDurationMs);
  if (minDur !== undefined) f.minDurationMs = minDur;
  const maxDur = toInt(raw.maxDurationMs);
  if (maxDur !== undefined) f.maxDurationMs = maxDur;

  if (typeof raw.from === 'string' && raw.from.trim()) f.from = raw.from;
  if (typeof raw.to === 'string' && raw.to.trim()) f.to = raw.to;
  if (typeof raw.source === 'string' && raw.source.trim()) f.source = raw.source;

  const trash = toBool(raw.trash);
  if (trash !== undefined) f.trash = trash;

  if (typeof raw.sort === 'string' && raw.sort in SORT_COLUMNS) {
    f.sort = raw.sort as NonNullable<AssetFilter['sort']>;
  }
  const order = typeof raw.order === 'string' ? raw.order.toLowerCase() : '';
  if (order === 'asc' || order === 'desc') f.order = order;

  return f;
}

/** 构造 WHERE 子句 + 参数 */
export function buildWhere(filter: AssetFilter): BuiltQuery {
  const where: string[] = [];
  const params: unknown[] = [];

  // 回收站：trash=1 只看已删，否则排除已删
  where.push(filter.trash ? 'a.deleted = 1' : 'a.deleted = 0');

  if (filter.kind) {
    where.push('a.kind = ?');
    params.push(filter.kind);
  }

  // status 支持逗号多值（OR）
  if (filter.status) {
    const list = filter.status.split(',').map((s) => s.trim()).filter(Boolean);
    if (list.length === 1) {
      where.push('a.status = ?');
      params.push(list[0]);
    } else if (list.length > 1) {
      where.push(`a.status IN (${list.map(() => '?').join(',')})`);
      params.push(...list);
    }
  }

  if (filter.ratingMin !== undefined) {
    where.push('a.rating >= ?');
    params.push(filter.ratingMin);
  }
  if (filter.minWidth !== undefined) {
    where.push('(a.width IS NOT NULL AND a.width >= ?)');
    params.push(filter.minWidth);
  }
  if (filter.minHeight !== undefined) {
    where.push('(a.height IS NOT NULL AND a.height >= ?)');
    params.push(filter.minHeight);
  }
  if (filter.minDurationMs !== undefined) {
    where.push('a.durationMs >= ?');
    params.push(filter.minDurationMs);
  }
  if (filter.maxDurationMs !== undefined) {
    where.push('a.durationMs <= ?');
    params.push(filter.maxDurationMs);
  }
  if (filter.from) {
    where.push('a.importedAt >= ?');
    params.push(filter.from);
  }
  if (filter.to) {
    where.push('a.importedAt <= ?');
    params.push(filter.to);
  }
  if (filter.source !== undefined) {
    const want = toBool(filter.source);
    if (want === true) where.push("a.sourceUrl IS NOT NULL AND a.sourceUrl <> ''");
    else if (want === false) where.push("(a.sourceUrl IS NULL OR a.sourceUrl = '')");
  }

  // 多标签 AND
  if (filter.tag) {
    const ids = filter.tag.split(',').map((s) => s.trim()).filter(Boolean);
    for (const tid of ids) {
      where.push('EXISTS (SELECT 1 FROM asset_tag at WHERE at.assetId = a.id AND at.tagId = ?)');
      params.push(tid);
    }
  }
  // excludeTag 支持逗号（任一命中即排除）
  if (filter.excludeTag) {
    const ids = filter.excludeTag.split(',').map((s) => s.trim()).filter(Boolean);
    for (const tid of ids) {
      where.push('NOT EXISTS (SELECT 1 FROM asset_tag at WHERE at.assetId = a.id AND at.tagId = ?)');
      params.push(tid);
    }
  }

  // 全文检索
  if (filter.q) {
    const sub = buildSearchSubquery(filter.q);
    if (sub) {
      where.push('a.id IN (' + sub.sql + ')');
      params.push(...sub.params);
    }
  }

  return { sql: where.join(' AND '), params };
}

export function buildOrderBy(filter: AssetFilter): string {
  const col = SORT_COLUMNS[filter.sort ?? 'importedAt'] ?? SORT_COLUMNS.importedAt!;
  const dir = filter.order === 'asc' ? 'ASC' : 'DESC';
  // 加 id 作为 tie-breaker，保证分页稳定
  return `ORDER BY ${col} ${dir}, a.id ${dir}`;
}

export const DEFAULT_LIMIT = 48;
export const MAX_LIMIT = 200;

/** cursor：base64url 编码的 offset（不透明） */
export function encodeCursor(offset: number): string {
  return Buffer.from(`o:${offset}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  try {
    const raw = Buffer.from(cursor, 'base64url').toString('utf8');
    const m = /^o:(\d+)$/.exec(raw);
    const n = m ? Number.parseInt(m[1], 10) : Number.NaN;
    return Number.isFinite(n) && n >= 0 ? n : 0;
  } catch {
    return 0;
  }
}

export function clampLimit(v: unknown): number {
  const n = toInt(v);
  if (n === undefined || n <= 0) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, n);
}

export interface AssetDbRowLike {
  id: string;
  kind: string;
  name: string;
  ext: string;
  size: number;
  width: number | null;
  height: number | null;
  durationMs: number;
  sha256: string;
  path: string;
  thumbStatus: string;
  exifJson: string | null;
  metaJson: string | null;
  rating: number;
  status: string;
  note: string;
  sourceUrl: string | null;
  deleted: number;
  importedAt: string;
  updatedAt: string;
}

/** 执行列表查询，返回 { rows, nextCursor } */
export function queryAssets(
  filter: AssetFilter,
  limit: number,
  offset: number,
): { rows: AssetDbRowLike[]; nextCursor: string | null } {
  const { sql: whereSql, params } = buildWhere(filter);
  const orderBy = buildOrderBy(filter);
  const sqlite = getSqlite();
  // 多取一条判断是否还有下一页
  const rows = sqlite
    .prepare(`SELECT a.* FROM asset a WHERE ${whereSql} ${orderBy} LIMIT ? OFFSET ?`)
    .all(...params, limit + 1, offset) as AssetDbRowLike[];
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;
  return { rows: page, nextCursor: hasMore ? encodeCursor(offset + limit) : null };
}

/** 统计筛选结果数量（智能文件夹 count / batch 用） */
export function countAssets(filter: AssetFilter): number {
  const { sql: whereSql, params } = buildWhere(filter);
  const r = getSqlite()
    .prepare(`SELECT COUNT(*) AS c FROM asset a WHERE ${whereSql}`)
    .get(...params) as { c: number };
  return r.c;
}

/** 取筛选结果的所有 id（batch all+filter 用），带上限保护 */
export function assetIdsForFilter(filter: AssetFilter, max = 200_000): string[] {
  const { sql: whereSql, params } = buildWhere(filter);
  const rows = getSqlite()
    .prepare(`SELECT a.id AS id FROM asset a WHERE ${whereSql} LIMIT ?`)
    .all(...params, max) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/* ---------------- 目录 mtime 增量缓存 ---------------- */

const DIR_MTIME_KEY = 'scan.dirMtime';

export function loadDirMtimeCache(): Record<string, number> {
  return getMeta<Record<string, number>>(DIR_MTIME_KEY, {});
}

export function saveDirMtimeCache(cache: Record<string, number>): void {
  // 只保留最近 20000 条，避免 settings 行无限膨胀
  const entries = Object.entries(cache).slice(-20_000);
  setMeta(DIR_MTIME_KEY, Object.fromEntries(entries));
}
