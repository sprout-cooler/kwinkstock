/**
 * SQLite 连接 + Drizzle 封装 + FTS 能力标志。
 */
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import { config, ensureRuntimeDirs } from '../config.js';
import { migrate } from './migrate.js';
import { schema } from './schema.js';

export type Sqlite = Database.Database;
export type Db = BetterSQLite3Database<typeof schema>;

let _sqlite: Sqlite | null = null;
let _db: Db | null = null;
let _fts5 = false;

export function openDatabase(): { db: Db; sqlite: Sqlite; fts5: boolean } {
  ensureRuntimeDirs();
  fs.mkdirSync(path.dirname(config.dbFile), { recursive: true });
  const sqlite = new Database(config.dbFile);
  sqlite.pragma('journal_mode = WAL');
  sqlite.pragma('foreign_keys = ON');
  const { fts5 } = migrate(sqlite as unknown as { exec(s: string): unknown; prepare(s: string): { all(): unknown[] } });
  const db = drizzle(sqlite, { schema });
  _sqlite = sqlite;
  _db = db;
  _fts5 = fts5;
  return { db, sqlite, fts5 };
}

export function getSqlite(): Sqlite {
  if (!_sqlite) throw new Error('数据库尚未初始化');
  return _sqlite;
}

export function getDb(): Db {
  if (!_db) throw new Error('数据库尚未初始化');
  return _db;
}

export function hasFts5(): boolean {
  return _fts5;
}

export function closeDatabase(): void {
  try {
    _sqlite?.close();
  } catch {
    /* ignore */
  }
  _sqlite = null;
  _db = null;
}
