/**
 * 任务中心路由（契约 §任务中心）
 *   GET  /api/tasks
 *   POST /api/tasks/:id/retry
 *   POST /api/tasks/clear
 */
import type { FastifyInstance } from 'fastify';
import { getSqlite } from '../db/index.js';
import { ApiError, ok } from '../lib/envelope.js';
import {
  clearFinishedTasks,
  getTask,
  listTasks,
  type TaskState,
  type TaskType,
} from '../lib/tasks.js';
import { enqueueThumb } from '../lib/thumb-queue.js';
import { retryTranscode } from '../lib/transcode-queue.js';
import { startScan } from '../lib/scanner.js';

export function registerTaskRoutes(app: FastifyInstance): void {
  app.get('/api/tasks', async (req) => {
    const q = req.query as Record<string, unknown>;
    const state = typeof q.state === 'string' ? (q.state as TaskState) : undefined;
    const type = typeof q.type === 'string' ? (q.type as TaskType) : undefined;
    const limitRaw = Number.parseInt(String(q.limit ?? '100'), 10);
    const limit = Number.isFinite(limitRaw) ? Math.min(500, Math.max(1, limitRaw)) : 100;
    const offsetRaw = Number.parseInt(String(q.cursor ?? '0'), 10);
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0;
    return ok(listTasks({ state, type, limit, offset }));
  });

  app.post('/api/tasks/:id/retry', async (req) => {
    const { id } = req.params as { id: string };
    const task = getTask(id);
    if (!task) throw ApiError.notFound('任务不存在');
    if (task.state === 'running' || task.state === 'pending') {
      // 正在跑的任务无需重试
      return ok({ id, state: task.state, retried: false });
    }

    const sqlite = getSqlite();
    switch (task.type) {
      case 'thumb': {
        if (!task.assetId) throw ApiError.badRequest('任务缺少 assetId，无法重试');
        sqlite.prepare(`UPDATE task SET state='failed' WHERE type='thumb' AND assetId=? AND state IN ('pending','running')`).run(task.assetId);
        sqlite.prepare(`DELETE FROM proxy_file WHERE assetId=?`).run(task.assetId);
        const newId = enqueueThumb(task.assetId);
        return ok({ id: newId, retried: true });
      }
      case 'transcode': {
        if (!task.assetId) throw ApiError.badRequest('任务缺少 assetId，无法重试');
        const row = sqlite.prepare(`SELECT path FROM asset WHERE id=?`).get(task.assetId) as
          | { path: string }
          | undefined;
        if (!row) throw ApiError.notFound('素材已不存在');
        const newId = retryTranscode(task.assetId, row.path);
        if (!newId) throw ApiError.badRequest('转码功能不可用（ffmpeg 缺失或已关闭）');
        return ok({ id: newId, retried: true });
      }
      case 'scan': {
        const r = startScan({ full: false });
        return ok({ id: r.taskId, retried: true });
      }
      default:
        // upload 任务是一次性的，不支持重放
        throw ApiError.badRequest(`${task.type} 任务不支持重试`);
    }
  });

  app.post('/api/tasks/clear', async () => ok({ cleared: clearFinishedTasks() }));

  /** 单任务详情（前端轮询用） */
  app.get('/api/tasks/:id', async (req) => {
    const { id } = req.params as { id: string };
    const t = getTask(id);
    if (!t) throw ApiError.notFound('任务不存在');
    return ok(t);
  });
}
