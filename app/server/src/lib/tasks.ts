/**
 * 任务中心（task 表）：scan / thumb / transcode / upload 四类。
 * 契约 `GET /api/tasks` → { items: [...], stats }
 */
import { getSqlite } from '../db/index.js';
import { ulid } from './ulid.js';

export type TaskType = 'scan' | 'thumb' | 'transcode' | 'upload';
export type TaskState = 'pending' | 'running' | 'done' | 'failed';

export interface TaskJson {
  id: string;
  type: TaskType;
  state: TaskState;
  title: string;
  detail: string;
  progress: number;
  assetId: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskInput {
  type: TaskType;
  title: string;
  detail?: string;
  assetId?: string | null;
  ref?: string | null;
  state?: TaskState;
  progress?: number;
}

interface TaskDbRow {
  id: string;
  type: string;
  state: string;
  title: string;
  detail: string;
  progress: number;
  assetId: string | null;
  error: string | null;
  ref: string | null;
  createdAt: string;
  updatedAt: string;
}

function toJson(r: TaskDbRow): TaskJson {
  return {
    id: r.id,
    type: r.type as TaskType,
    state: r.state as TaskState,
    title: r.title,
    detail: r.detail,
    progress: Math.max(0, Math.min(100, r.progress)),
    assetId: r.assetId,
    error: r.error,
    createdAt: r.createdAt,
    updatedAt: r.updatedAt,
  };
}

/** 创建任务，返回任务 id */
export function createTask(input: TaskInput): string {
  const id = ulid();
  const now = new Date().toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO task (id, type, state, title, detail, progress, assetId, error, ref, createdAt, updatedAt)
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    )
    .run(
      id,
      input.type,
      input.state ?? 'pending',
      input.title,
      input.detail ?? '',
      input.progress ?? 0,
      input.assetId ?? null,
      input.ref ?? null,
      now,
      now,
    );
  return id;
}

export function getTask(id: string): TaskJson | null {
  const r = getSqlite().prepare(`SELECT * FROM task WHERE id = ?`).get(id) as TaskDbRow | undefined;
  return r ? toJson(r) : null;
}

export function updateTask(
  id: string,
  patch: Partial<Pick<TaskJson, 'state' | 'progress' | 'title' | 'detail' | 'error'>> & { assetId?: string | null },
): TaskJson | null {
  const cur = getSqlite().prepare(`SELECT * FROM task WHERE id = ?`).get(id) as TaskDbRow | undefined;
  if (!cur) return null;
  const next = {
    state: patch.state ?? cur.state,
    title: patch.title ?? cur.title,
    detail: patch.detail ?? cur.detail,
    progress: patch.progress ?? cur.progress,
    error: patch.error === undefined ? cur.error : patch.error,
    assetId: patch.assetId === undefined ? cur.assetId : patch.assetId,
  };
  getSqlite()
    .prepare(
      `UPDATE task SET state=?, title=?, detail=?, progress=?, error=?, assetId=?, updatedAt=? WHERE id=?`,
    )
    .run(
      next.state,
      next.title,
      next.detail,
      Math.max(0, Math.min(100, next.progress)),
      next.error,
      next.assetId,
      new Date().toISOString(),
      id,
    );
  return getTask(id);
}

export function finishTask(id: string, state: 'done' | 'failed', detail?: string, error?: string | null): void {
  updateTask(id, {
    state,
    progress: state === 'done' ? 100 : undefined,
    detail: detail ?? undefined,
    error: error ?? (state === 'failed' ? '未知错误' : null),
  });
}

/** 是否还有同类型未结束任务 */
export function hasActiveTask(type: TaskType, ref?: string | null): boolean {
  const sql = ref
    ? `SELECT COUNT(*) AS c FROM task WHERE type=? AND state IN ('pending','running') AND ref=?`
    : `SELECT COUNT(*) AS c FROM task WHERE type=? AND state IN ('pending','running')`;
  const r = (ref
    ? getSqlite().prepare(sql).get(type, ref)
    : getSqlite().prepare(sql).get(type)) as { c: number };
  return r.c > 0;
}

export function listTasks(opts: {
  state?: TaskState;
  type?: TaskType;
  limit?: number;
  offset?: number;
} = {}): { items: TaskJson[]; stats: Record<string, number> } {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.state) {
    where.push('state = ?');
    params.push(opts.state);
  }
  if (opts.type) {
    where.push('type = ?');
    params.push(opts.type);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';

  const rows = getSqlite()
    .prepare(`SELECT * FROM task ${whereSql} ORDER BY createdAt DESC, rowid DESC LIMIT ? OFFSET ?`)
    .all(...params, opts.limit ?? 100, opts.offset ?? 0) as TaskDbRow[];

  const statRows = getSqlite()
    .prepare(`SELECT state, type, COUNT(*) AS c FROM task GROUP BY state, type`)
    .all() as Array<{ state: string; type: string; c: number }>;

  const stats: Record<string, number> = {
    total: 0,
    pending: 0,
    running: 0,
    done: 0,
    failed: 0,
    scan: 0,
    thumb: 0,
    transcode: 0,
    upload: 0,
  };
  for (const r of statRows) {
    stats.total += r.c;
    if (r.state in stats) stats[r.state] = (stats[r.state] ?? 0) + r.c;
    if (r.type in stats) stats[r.type] = (stats[r.type] ?? 0) + r.c;
  }

  return { items: rows.map(toJson), stats };
}

/** 清掉已结束任务 */
export function clearFinishedTasks(): number {
  const info = getSqlite()
    .prepare(`DELETE FROM task WHERE state IN ('done','failed')`)
    .run();
  return info.changes;
}

/** 某素材最近一条未结束的 thumb 任务 */
export function findPendingThumbTask(assetId: string): TaskJson | null {
  const r = getSqlite()
    .prepare(
      `SELECT * FROM task WHERE type='thumb' AND assetId=? AND state IN ('pending','running')
       ORDER BY createdAt DESC LIMIT 1`,
    )
    .get(assetId) as TaskDbRow | undefined;
  return r ? toJson(r) : null;
}
