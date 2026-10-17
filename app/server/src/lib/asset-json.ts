/**
 * Asset 行 → 契约 Asset JSON 的序列化，以及标签批量附加。
 */
import { getSqlite } from '../db/index.js';
import type { AssetKind } from './kinds.js';

export interface AssetJson {
  id: string;
  kind: AssetKind;
  name: string;
  ext: string;
  size: number;
  width: number;
  height: number;
  durationMs: number;
  sha256: string;
  path: string;
  thumbStatus: 'none' | 'pending' | 'done' | 'failed';
  hasProxy: boolean;
  exif: Record<string, unknown>;
  meta: Record<string, unknown>;
  rating: number;
  status: string;
  note: string;
  sourceUrl: string | null;
  tags: Array<{ id: string; name: string; color: string }>;
  versionCount: number;
  deleted: boolean;
  importedAt: string;
  updatedAt: string;
}

export interface AssetDbRow {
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

export interface TagJson {
  id: string;
  name: string;
  color: string;
}

function parseJson(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw) as unknown;
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

/** 单行 → Asset JSON（不含 tags / versionCount / hasProxy，由调用方补） */
export function rowToAssetBase(
  row: AssetDbRow,
): Omit<AssetJson, 'tags' | 'versionCount' | 'hasProxy'> {
  return {
    id: row.id,
    kind: row.kind as AssetKind,
    name: row.name,
    ext: row.ext,
    size: row.size,
    width: row.width ?? 0,
    height: row.height ?? 0,
    durationMs: row.durationMs ?? 0,
    sha256: row.sha256,
    path: row.path,
    thumbStatus: (row.thumbStatus || 'none') as AssetJson['thumbStatus'],
    exif: parseJson(row.exifJson),
    meta: parseJson(row.metaJson),
    rating: row.rating ?? 0,
    status: row.status,
    note: row.note ?? '',
    sourceUrl: row.sourceUrl,
    deleted: row.deleted === 1,
    importedAt: row.importedAt,
    updatedAt: row.updatedAt,
  };
}

/** 批量取某批素材的标签映射 */
export function tagsForAssets(ids: string[]): Map<string, TagJson[]> {
  const map = new Map<string, TagJson[]>();
  if (ids.length === 0) return map;
  const sqlite = getSqlite();
  // 分片避免超过 SQLite 变量上限（默认 32766，这里保守取 500）
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    const placeholders = slice.map(() => '?').join(',');
    const rows = sqlite
      .prepare(
        `SELECT at.assetId AS assetId, t.id AS id, t.name AS name, t.color AS color
         FROM asset_tag at JOIN tag t ON t.id = at.tagId
         WHERE at.assetId IN (${placeholders})
         ORDER BY t.name`,
      )
      .all(...slice) as Array<{ assetId: string; id: string; name: string; color: string }>;
    for (const r of rows) {
      const arr = map.get(r.assetId) ?? [];
      arr.push({ id: r.id, name: r.name, color: r.color });
      map.set(r.assetId, arr);
    }
  }
  return map;
}

/** 批量取版本数 */
export function versionCountsForAssets(ids: string[]): Map<string, number> {
  const map = new Map<string, number>();
  if (ids.length === 0) return map;
  const sqlite = getSqlite();
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    const placeholders = slice.map(() => '?').join(',');
    const rows = sqlite
      .prepare(
        `SELECT assetId, COUNT(*) AS c FROM asset_version WHERE assetId IN (${placeholders}) GROUP BY assetId`,
      )
      .all(...slice) as Array<{ assetId: string; c: number }>;
    for (const r of rows) map.set(r.assetId, r.c);
  }
  return map;
}

/** 批量取 hasProxy */
export function proxyMapForAssets(ids: string[]): Set<string> {
  const out = new Set<string>();
  if (ids.length === 0) return out;
  const sqlite = getSqlite();
  for (let i = 0; i < ids.length; i += 500) {
    const slice = ids.slice(i, i + 500);
    const placeholders = slice.map(() => '?').join(',');
    const rows = sqlite
      .prepare(`SELECT assetId FROM proxy_file WHERE assetId IN (${placeholders})`)
      .all(...slice) as Array<{ assetId: string }>;
    for (const r of rows) out.add(r.assetId);
  }
  return out;
}

/** 批量组装完整 Asset JSON */
export function toAssetJsonList(rows: AssetDbRow[]): AssetJson[] {
  const ids = rows.map((r) => r.id);
  const tagMap = tagsForAssets(ids);
  const verMap = versionCountsForAssets(ids);
  const proxySet = proxyMapForAssets(ids);
  return rows.map((r) => ({
    ...rowToAssetBase(r),
    // 版本数至少为 1（主文件本身算一版）
    versionCount: Math.max(1, verMap.get(r.id) ?? 0),
    hasProxy: proxySet.has(r.id),
    tags: tagMap.get(r.id) ?? [],
  }));
}

/** 单个组装 */
export function toAssetJson(row: AssetDbRow): AssetJson {
  return toAssetJsonList([row])[0]!;
}
