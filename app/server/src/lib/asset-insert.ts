/**
 * asset 行插入的唯一入口（扫描 / 上传 / 采集 / 版本登记共用）。
 * 保证 id 为 ULID、sha256 去重、asset_version 记第一版。
 */
import { getSqlite } from '../db/index.js';
import { ulid } from './ulid.js';
import type { AssetKind } from './kinds.js';

export interface InsertAssetInput {
  kind: AssetKind;
  name: string;
  ext: string;
  size: number;
  width?: number | null;
  height?: number | null;
  durationMs?: number;
  sha256: string;
  path: string;
  thumbStatus?: 'none' | 'pending' | 'done' | 'failed';
  exif?: Record<string, unknown>;
  meta?: Record<string, unknown>;
  rating?: number;
  status?: string;
  note?: string;
  sourceUrl?: string | null;
  importedAt?: string;
}

export class DuplicateAssetError extends Error {
  constructor(public readonly existingId: string) {
    super(`素材已存在（sha256 重复）: ${existingId}`);
    this.name = 'DuplicateAssetError';
  }
}

/**
 * 插入 asset。
 * - sha256 已存在 → 抛 DuplicateAssetError(existingId)
 * - 同时写 asset_version ver=1
 */
export function insertAssetRow(input: InsertAssetInput): string {
  const sqlite = getSqlite();
  const dup = sqlite.prepare(`SELECT id FROM asset WHERE sha256=?`).get(input.sha256) as
    | { id: string }
    | undefined;
  if (dup) throw new DuplicateAssetError(dup.id);

  const id = ulid();
  const now = new Date().toISOString();
  const importedAt = input.importedAt ?? now;

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `INSERT INTO asset (id, kind, name, ext, size, width, height, durationMs, sha256, path,
           thumbStatus, exifJson, metaJson, rating, status, note, sourceUrl, deleted, importedAt, updatedAt)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?)`,
      )
      .run(
        id,
        input.kind,
        input.name,
        input.ext,
        input.size,
        input.width ?? null,
        input.height ?? null,
        input.durationMs ?? 0,
        input.sha256,
        input.path,
        input.thumbStatus ?? 'none',
        JSON.stringify(input.exif ?? {}),
        JSON.stringify(input.meta ?? {}),
        input.rating ?? 0,
        input.status ?? 'inbox',
        input.note ?? '',
        input.sourceUrl ?? null,
        importedAt,
        now,
      );
    // 主文件本身算 ver 1
    sqlite
      .prepare(
        `INSERT INTO asset_version (id, assetId, ver, size, note, path, createdAt) VALUES (?,?,?,?,?,?,?)`,
      )
      .run(ulid(), id, 1, input.size, '', input.path, now);
  });
  tx();
  return id;
}
