/**
 * Drizzle schema（仅用于类型推导 + 查询构造）。
 * 建表走 db/migrate.ts 的 `CREATE TABLE IF NOT EXISTS` 原始 SQL（契约/工程要求），
 * 这里定义的列名与 migrate.ts 保持一致。
 */
import { sql } from 'drizzle-orm';
import { index, integer, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const asset = sqliteTable(
  'asset',
  {
    id: text('id').primaryKey(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    ext: text('ext').notNull().default(''),
    size: integer('size').notNull().default(0),
    width: integer('width'),
    height: integer('height'),
    durationMs: integer('durationMs').notNull().default(0),
    sha256: text('sha256').notNull(),
    path: text('path').notNull(),
    thumbStatus: text('thumbStatus').notNull().default('none'),
    exifJson: text('exifJson'),
    metaJson: text('metaJson'),
    rating: integer('rating').notNull().default(0),
    status: text('status').notNull().default('inbox'),
    note: text('note').notNull().default(''),
    sourceUrl: text('sourceUrl'),
    deleted: integer('deleted').notNull().default(0),
    importedAt: text('importedAt').notNull(),
    updatedAt: text('updatedAt').notNull(),
  },
  (t) => [
    uniqueIndex('asset_sha256_uq').on(t.sha256),
    index('asset_path_idx').on(t.path),
    index('asset_kind_idx').on(t.kind),
    index('asset_status_idx').on(t.status),
    index('asset_importedAt_idx').on(t.importedAt),
    index('asset_deleted_idx').on(t.deleted),
  ],
);

export const assetVersion = sqliteTable(
  'asset_version',
  {
    id: text('id').primaryKey(),
    assetId: text('assetId').notNull(),
    ver: integer('ver').notNull(),
    size: integer('size').notNull().default(0),
    note: text('note').notNull().default(''),
    path: text('path').notNull(),
    createdAt: text('createdAt').notNull(),
  },
  (t) => [index('asset_version_asset_idx').on(t.assetId)],
);

export const tag = sqliteTable(
  'tag',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    color: text('color').notNull().default('#4f8cff'),
    createdAt: text('createdAt').notNull(),
  },
  (t) => [uniqueIndex('tag_name_uq').on(t.name)],
);

export const assetTag = sqliteTable(
  'asset_tag',
  {
    assetId: text('assetId').notNull(),
    tagId: text('tagId').notNull(),
  },
  (t) => [
    uniqueIndex('asset_tag_uq').on(t.assetId, t.tagId),
    index('asset_tag_tag_idx').on(t.tagId),
  ],
);

export const smartFolder = sqliteTable('smart_folder', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  queryJson: text('queryJson').notNull(),
  icon: text('icon'),
  createdAt: text('createdAt').notNull(),
});

export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  valueJson: text('valueJson').notNull(),
  updatedAt: text('updatedAt').notNull(),
});

export const opLog = sqliteTable(
  'op_log',
  {
    id: text('id').primaryKey(),
    at: text('at').notNull(),
    userId: text('userId'),
    action: text('action').notNull(),
    targetId: text('targetId'),
    detailJson: text('detailJson'),
  },
  (t) => [index('op_log_at_idx').on(t.at)],
);

export const collectorToken = sqliteTable('collector_token', {
  id: text('id').primaryKey(),
  token: text('token').notNull(),
  createdAt: text('createdAt').notNull(),
  lastUsedAt: text('lastUsedAt'),
  scopes: text('scopes').notNull().default('["import","tags","ping"]'),
  revoked: integer('revoked').notNull().default(0),
});

export const task = sqliteTable(
  'task',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    state: text('state').notNull().default('pending'),
    title: text('title').notNull().default(''),
    detail: text('detail').notNull().default(''),
    progress: integer('progress').notNull().default(0),
    assetId: text('assetId'),
    error: text('error'),
    ref: text('ref'),
    createdAt: text('createdAt').notNull(),
    updatedAt: text('updatedAt').notNull(),
  },
  (t) => [
    index('task_state_idx').on(t.state),
    index('task_type_idx').on(t.type),
    index('task_createdAt_idx').on(t.createdAt),
  ],
);

/** 转码代理缓存记录（一个素材至多一条活跃记录） */
export const proxyFile = sqliteTable(
  'proxy_file',
  {
    id: text('id').primaryKey(),
    assetId: text('assetId').notNull(),
    path: text('path').notNull(),
    bytes: integer('bytes').notNull().default(0),
    createdAt: text('createdAt').notNull(),
    lastUsedAt: text('lastUsedAt').notNull(),
  },
  (t) => [
    uniqueIndex('proxy_file_asset_uq').on(t.assetId),
    index('proxy_file_lastUsedAt_idx').on(t.lastUsedAt),
  ],
);

export const schema = {
  asset, assetVersion, tag, assetTag, smartFolder,
  settings, opLog, collectorToken, task, proxyFile,
};

export type AssetRow = typeof asset.$inferSelect;
export type NewAssetRow = typeof asset.$inferInsert;
export type TagRow = typeof tag.$inferSelect;
export type TaskRow = typeof task.$inferSelect;
export type AssetVersionRow = typeof assetVersion.$inferSelect;
export type SmartFolderRow = typeof smartFolder.$inferSelect;
export type ProxyFileRow = typeof proxyFile.$inferSelect;

/** 供 raw sql 片段复用的当前时间表达式 */
export const nowSql = sql`strftime('%Y-%m-%dT%H:%M:%fZ','now')`;
