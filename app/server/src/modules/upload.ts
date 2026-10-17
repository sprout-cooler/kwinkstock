/**
 * 上传（契约 §入库扫描 末行）
 *   POST /api/upload
 *   multipart: files(可多) + 可选 tagIds(逗号分隔) + note
 *   → 存到 uploaded/YYYY/MM/，返回 { items: Asset[] }
 */
import type { FastifyInstance } from 'fastify';
import { ApiError, ok } from '../lib/envelope.js';
import { ingestFile } from '../lib/ingest.js';
import { createTask, finishTask } from '../lib/tasks.js';
import type { AssetJson } from '../lib/asset-json.js';

const MAX_FILE_SIZE = 4 * 1024 * 1024 * 1024; // 4GiB

export function registerUploadRoutes(app: FastifyInstance): void {
  app.post('/api/upload', async (req, reply) => {
    if (!req.isMultipart()) {
      throw ApiError.badRequest('请求必须是 multipart/form-data');
    }

    const taskId = createTask({
      type: 'upload',
      title: '接收上传',
      state: 'running',
    });

    const items: AssetJson[] = [];
    const failed: Array<{ filename: string; reason: string }> = [];
    let tagIds: string[] = [];
    let note = '';

    try {
      for await (const part of req.parts()) {
        if (part.type === 'field') {
          const name = part.fieldname;
          const value = String(part.value ?? '');
          if (name === 'tagIds') {
            tagIds = value.split(',').map((s) => s.trim()).filter(Boolean);
          } else if (name === 'note') {
            note = value;
          }
          continue;
        }
        // file part
        const outcome = await ingestFile({
          filename: part.filename || 'file',
          stream: part.file,
          layout: 'uploaded',
          note,
          tagIds,
          sourceUrl: null,
        });
        if (outcome.status === 'imported') items.push(outcome.asset);
        else if (outcome.status === 'duplicate') {
          failed.push({ filename: part.filename, reason: 'duplicate' });
        } else {
          failed.push({ filename: part.filename, reason: outcome.reason });
        }
      }
    } catch (err) {
      finishTask(taskId, 'failed', undefined, err instanceof Error ? err.message : String(err));
      throw ApiError.badRequest(err instanceof Error ? err.message : '上传失败');
    }

    if (items.length === 0 && failed.length === 0) {
      throw ApiError.badRequest('没有收到任何文件（字段名应为 files）');
    }

    finishTask(taskId, 'done', `入库 ${items.length}，失败 ${failed.length}`);
    return reply.code(failed.length === 0 ? 201 : 200).send(ok({ items, failed }));
  });
}

export { MAX_FILE_SIZE };
