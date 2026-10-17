/**
 * 启动时自动建表 / 建索引（`CREATE TABLE IF NOT EXISTS` 原始 SQL）。
 * 不依赖 drizzle-kit 生成的迁移文件。
 *
 * 同时负责：
 *  - PRAGMA journal_mode=WAL / foreign_keys=ON
 *  - FTS5 能力探测与 asset_fts 虚表/触发器创建（不支持则降级 LIKE）
 */

export interface MigrateResult {
  fts5: boolean;
}

const DDL = [
  `CREATE TABLE IF NOT EXISTS asset (
     id           TEXT PRIMARY KEY,
     kind         TEXT NOT NULL,
     name         TEXT NOT NULL,
     ext          TEXT NOT NULL DEFAULT '',
     size         INTEGER NOT NULL DEFAULT 0,
     width        INTEGER,
     height       INTEGER,
     durationMs   INTEGER NOT NULL DEFAULT 0,
     sha256       TEXT NOT NULL,
     path         TEXT NOT NULL,
     thumbStatus  TEXT NOT NULL DEFAULT 'none',
     exifJson     TEXT,
     metaJson     TEXT,
     rating       INTEGER NOT NULL DEFAULT 0,
     status       TEXT NOT NULL DEFAULT 'inbox',
     note         TEXT NOT NULL DEFAULT '',
     sourceUrl    TEXT,
     deleted      INTEGER NOT NULL DEFAULT 0,
     importedAt   TEXT NOT NULL,
     updatedAt    TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS asset_sha256_uq ON asset (sha256)`,
  `CREATE INDEX IF NOT EXISTS asset_path_idx ON asset (path)`,
  `CREATE INDEX IF NOT EXISTS asset_kind_idx ON asset (kind)`,
  `CREATE INDEX IF NOT EXISTS asset_status_idx ON asset (status)`,
  `CREATE INDEX IF NOT EXISTS asset_importedAt_idx ON asset (importedAt)`,
  `CREATE INDEX IF NOT EXISTS asset_deleted_idx ON asset (deleted)`,

  `CREATE TABLE IF NOT EXISTS asset_version (
     id        TEXT PRIMARY KEY,
     assetId   TEXT NOT NULL,
     ver       INTEGER NOT NULL,
     size      INTEGER NOT NULL DEFAULT 0,
     note      TEXT NOT NULL DEFAULT '',
     path      TEXT NOT NULL,
     createdAt TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS asset_version_asset_idx ON asset_version (assetId)`,

  `CREATE TABLE IF NOT EXISTS tag (
     id        TEXT PRIMARY KEY,
     name      TEXT NOT NULL,
     color     TEXT NOT NULL DEFAULT '#4f8cff',
     createdAt TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tag_name_uq ON tag (name)`,

  `CREATE TABLE IF NOT EXISTS asset_tag (
     assetId TEXT NOT NULL,
     tagId   TEXT NOT NULL,
     PRIMARY KEY (assetId, tagId)
   )`,
  `CREATE INDEX IF NOT EXISTS asset_tag_tag_idx ON asset_tag (tagId)`,

  `CREATE TABLE IF NOT EXISTS smart_folder (
     id        TEXT PRIMARY KEY,
     name      TEXT NOT NULL,
     queryJson TEXT NOT NULL,
     icon      TEXT,
     createdAt TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS settings (
     key        TEXT PRIMARY KEY,
     valueJson  TEXT NOT NULL,
     updatedAt  TEXT NOT NULL
   )`,

  `CREATE TABLE IF NOT EXISTS op_log (
     id         TEXT PRIMARY KEY,
     at         TEXT NOT NULL,
     userId     TEXT,
     action     TEXT NOT NULL,
     targetId   TEXT,
     detailJson TEXT
   )`,
  `CREATE INDEX IF NOT EXISTS op_log_at_idx ON op_log (at)`,

  `CREATE TABLE IF NOT EXISTS collector_token (
     id         TEXT PRIMARY KEY,
     token      TEXT NOT NULL,
     createdAt  TEXT NOT NULL,
     lastUsedAt TEXT,
     scopes     TEXT NOT NULL DEFAULT '["import","tags","ping"]',
     revoked    INTEGER NOT NULL DEFAULT 0
   )`,

  `CREATE TABLE IF NOT EXISTS task (
     id        TEXT PRIMARY KEY,
     type      TEXT NOT NULL,
     state     TEXT NOT NULL DEFAULT 'pending',
     title     TEXT NOT NULL DEFAULT '',
     detail    TEXT NOT NULL DEFAULT '',
     progress  INTEGER NOT NULL DEFAULT 0,
     assetId   TEXT,
     error     TEXT,
     ref       TEXT,
     createdAt TEXT NOT NULL,
     updatedAt TEXT NOT NULL
   )`,
  `CREATE INDEX IF NOT EXISTS task_state_idx ON task (state)`,
  `CREATE INDEX IF NOT EXISTS task_type_idx ON task (type)`,
  `CREATE INDEX IF NOT EXISTS task_createdAt_idx ON task (createdAt)`,

  `CREATE TABLE IF NOT EXISTS proxy_file (
     id         TEXT PRIMARY KEY,
     assetId    TEXT NOT NULL,
     path       TEXT NOT NULL,
     bytes      INTEGER NOT NULL DEFAULT 0,
     createdAt  TEXT NOT NULL,
     lastUsedAt TEXT NOT NULL
   )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS proxy_file_asset_uq ON proxy_file (assetId)`,
  `CREATE INDEX IF NOT EXISTS proxy_file_lastUsedAt_idx ON proxy_file (lastUsedAt)`,
];

/** FTS5 虚表：素材名 / 备注 / 标签名 三列可检索 */
const FTS_DDL = [
  `CREATE VIRTUAL TABLE IF NOT EXISTS asset_fts USING fts5(
     name, note, tagNames, content='', tokenize='unicode61 remove_diacritics 2'
   )`,
  // 触发器保证 FTS 与主表同步（tagNames 由 asset_tag 聚合，单独一个触发器不够，
  // 故 tagNames 由应用层在标签变更时重算；name/note 用触发器兜底）
  `CREATE TRIGGER IF NOT EXISTS asset_fts_ai AFTER INSERT ON asset BEGIN
     INSERT INTO asset_fts(rowid, name, note, tagNames)
     VALUES (new.rowid, new.name, new.note, '');
   END`,
  `CREATE TRIGGER IF NOT EXISTS asset_fts_ad AFTER DELETE ON asset BEGIN
     INSERT INTO asset_fts(asset_fts, rowid, name, note, tagNames)
     VALUES ('delete', old.rowid, old.name, old.note, '');
   END`,
  `CREATE TRIGGER IF NOT EXISTS asset_fts_au AFTER UPDATE OF name, note ON asset BEGIN
     INSERT INTO asset_fts(asset_fts, rowid, name, note, tagNames)
     VALUES ('delete', old.rowid, old.name, old.note, '');
     INSERT INTO asset_fts(rowid, name, note, tagNames)
     VALUES (new.rowid, new.name, new.note, '');
   END`,
];

/** 探测当前 sqlite 编译是否支持 FTS5 */
export function detectFts5(db: {
  prepare(sql: string): { all(): unknown[] };
  exec(sql: string): unknown;
}): boolean {
  try {
    // 直接尝试建一个临时虚表，最可靠
    db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS temp.__fts5_probe USING fts5(x)`);
    db.exec(`DROP TABLE IF EXISTS temp.__fts5_probe`);
    return true;
  } catch {
    try {
      const rows = db
        .prepare(`SELECT compile_options AS o FROM pragma_compile_options`)
        .all() as Array<{ o: string }>;
      return rows.some((r) => /FTS5/i.test(r.o));
    } catch {
      return false;
    }
  }
}

export function migrate(db: {
  exec(sql: string): unknown;
  prepare(sql: string): { all(): unknown[] };
}): MigrateResult {
  db.exec(`PRAGMA journal_mode=WAL`);
  db.exec(`PRAGMA foreign_keys=ON`);
  db.exec(`PRAGMA busy_timeout=5000`);
  db.exec(`PRAGMA synchronous=NORMAL`);

  for (const stmt of DDL) db.exec(stmt);

  const fts5 = detectFts5(db);
  if (fts5) {
    for (const stmt of FTS_DDL) {
      try {
        db.exec(stmt);
      } catch {
        // 已存在的触发器/虚表冲突不致命
      }
    }
  }
  return { fts5 };
}
