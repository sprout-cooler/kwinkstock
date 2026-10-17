/**
 * 采集 API（契约 §采集，插件专用，Token 鉴权，不走网关登录态）
 *   GET    /api/collector/ping
 *   GET    /api/collector/tags
 *   POST   /api/collector/import
 *   GET    /api/collector/token        （走网关登录态）
 *   POST   /api/collector/token/rotate
 *   DELETE /api/collector/token
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm } from 'node:fs/promises';
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { getSqlite } from '../db/index.js';
import { ApiError, ok } from '../lib/envelope.js';
import { ingestFile } from '../lib/ingest.js';
import { ulid } from '../lib/ulid.js';
import { createTask, finishTask } from '../lib/tasks.js';
import { listTags, type TagJson } from './tags.js';
import type { AssetJson } from '../lib/asset-json.js';
import type { FastifyRequest } from 'fastify';

const TOKEN_ID = 'current';

export interface TokenJson {
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
  scopes: string[];
}

interface TokenRow {
  id: string;
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
  scopes: string;
  revoked: number;
}

function newToken(): string {
  // 32 字节 → 43 字符 base64url
  return randomBytes(32).toString('base64url');
}

function rowToTokenJson(r: TokenRow): TokenJson {
  let scopes: string[] = ['import', 'tags', 'ping'];
  try {
    const parsed = JSON.parse(r.scopes) as unknown;
    if (Array.isArray(parsed)) scopes = parsed.filter((x): x is string => typeof x === 'string');
  } catch {
    /* ignore */
  }
  return { token: r.token, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, scopes };
}

export function getCurrentTokenRow(): TokenRow | null {
  const r = getSqlite().prepare(`SELECT * FROM collector_token WHERE id=?`).get(TOKEN_ID) as
    | TokenRow
    | undefined;
  return r ?? null;
}

/** 取当前有效 token，不存在则生成 */
export function ensureToken(): TokenJson {
  const cur = getCurrentTokenRow();
  if (cur && cur.revoked === 0) return rowToTokenJson(cur);
  const token = newToken();
  const now = new Date().toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO collector_token (id, token, createdAt, lastUsedAt, scopes, revoked)
       VALUES (?,?,?,NULL,?,0)
       ON CONFLICT(id) DO UPDATE SET token=excluded.token, createdAt=excluded.createdAt,
         lastUsedAt=NULL, scopes=excluded.scopes, revoked=0`,
    )
    .run(TOKEN_ID, token, now, JSON.stringify(['import', 'tags', 'ping']));
  return rowToTokenJson(getCurrentTokenRow()!);
}

export function rotateToken(): TokenJson {
  const token = newToken();
  const now = new Date().toISOString();
  getSqlite()
    .prepare(
      `INSERT INTO collector_token (id, token, createdAt, lastUsedAt, scopes, revoked)
       VALUES (?,?,?,NULL,?,0)
       ON CONFLICT(id) DO UPDATE SET token=excluded.token, createdAt=excluded.createdAt,
         lastUsedAt=NULL, revoked=0`,
    )
    .run(TOKEN_ID, token, now, JSON.stringify(['import', 'tags', 'ping']));
  return rowToTokenJson(getCurrentTokenRow()!);
}

export function revokeToken(): { id: string } {
  getSqlite().prepare(`DELETE FROM collector_token WHERE id=?`).run(TOKEN_ID);
  return { id: TOKEN_ID };
}

function constantTimeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ba.length !== bb.length) return false;
  return timingSafeEqual(ba, bb);
}

/** 从请求提取 token：Authorization: Bearer <t> 或 X-Collector-Token */
export function extractToken(req: FastifyRequest): string | null {
  const auth = req.headers.authorization;
  if (typeof auth === 'string') {
    const m = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (m?.[1]) return m[1].trim();
  }
  const h = req.headers['x-collector-token'];
  const v = Array.isArray(h) ? h[0] : h;
  if (typeof v === 'string' && v.trim()) return v.trim();
  return null;
}

/** Token 鉴权前置钩子 */
async function requireCollectorToken(req: FastifyRequest): Promise<void> {
  const provided = extractToken(req);
  if (!provided) throw ApiError.unauthorized('缺少采集 Token');
  const cur = getCurrentTokenRow();
  if (!cur || cur.revoked === 1) throw ApiError.unauthorized('采集 Token 无效或已被吊销');
  if (!constantTimeEqual(provided, cur.token)) throw ApiError.unauthorized('采集 Token 无效');
  getSqlite()
    .prepare(`UPDATE collector_token SET lastUsedAt=? WHERE id=?`)
    .run(new Date().toISOString(), cur.id);
}

/** 采集 item（与 files 按索引一一对应） */
interface CollectorItem {
  filename?: string;
  url?: string;
  note?: string;
  tagIds?: string[];
}

export function registerCollectorRoutes(app: FastifyInstance): void {
  /* ---- Token 管理（走网关登录态） ---- */
  app.get('/api/collector/token', async () => ok(ensureToken()));

  app.post('/api/collector/token/rotate', async () => ok(rotateToken()));

  app.delete('/api/collector/token', async () => ok(revokeToken()));

  /* ---- 插件接口（Token 鉴权） ---- */
  app.get('/api/collector/ping', { preHandler: requireCollectorToken }, async () =>
    ok({ app: 'kwinkstock', version: config.appVersion, ok: true }),
  );

  app.get('/api/collector/tags', { preHandler: requireCollectorToken }, async () => {
    const items: Array<Omit<TagJson, 'count'>> = listTags().map((t) => ({
      id: t.id,
      name: t.name,
      color: t.color,
    }));
    return ok({ items });
  });

  app.post('/api/collector/import', { preHandler: requireCollectorToken }, async (req, reply) => {
    if (!req.isMultipart()) {
      throw ApiError.badRequest('请求必须是 multipart/form-data');
    }

    const taskId = createTask({ type: 'upload', title: '采集入库', state: 'running' });

    // 先把 files 的元信息收齐（files 与 items 按索引对应，故需要缓冲 parts）
    // 为避免大文件全部驻留内存：先把每个 file 落到 tmp，再在 items 到达后处理。
    // 但 multipart 的字段顺序不保证 items 在 files 之后或之前，
    // 因此采用「两段式」：读到 items 字段后再决定；文件流即时写入 tmp 文件。
    const staged: Array<{ filename: string; tmpPath: string; index: number }> = [];
    let itemsJson: string | null = null;
    const tmpFiles: string[] = [];
    let fileIndex = 0;

    try {
      for await (const part of req.parts()) {
        if (part.type === 'field') {
          if (part.fieldname === 'items') {
            itemsJson = String(part.value ?? '');
          }
          continue;
        }
        const idx = fileIndex++;
        const filename = part.filename || `file-${idx}`;
        const tmpPath = `${config.tmpDir}/collector-${ulid()}-${idx}.part`;
        tmpFiles.push(tmpPath);
        const ws = createWriteStream(tmpPath);
        try {
          await pipelineAsync(part.file, ws);
        } catch (e) {
          throw new Error(`写入临时文件失败: ${e instanceof Error ? e.message : String(e)}`);
        }
        staged.push({ filename, tmpPath, index: idx });
      }

      let items: CollectorItem[] = [];
      if (itemsJson) {
        try {
          const parsed = JSON.parse(itemsJson) as unknown;
          if (!Array.isArray(parsed)) throw new Error('items 必须是数组');
          items = parsed as CollectorItem[];
        } catch (e) {
          throw ApiError.badRequest(`items 解析失败: ${e instanceof Error ? e.message : String(e)}`);
        }
      }

      const imported: AssetJson[] = [];
      const skipped: Array<{ filename: string; reason: string }> = [];
      const failed: Array<{ filename: string; reason: string }> = [];

      for (const s of staged) {
        const meta = items[s.index] ?? {};
        const displayName = meta.filename || s.filename;
        const tagIds = Array.isArray(meta.tagIds)
          ? meta.tagIds.filter((x): x is string => typeof x === 'string')
          : [];
        try {
          const outcome = await ingestFile({
            filename: displayName,
            stream: createReadStream(s.tmpPath),
            layout: 'collected',
            note: typeof meta.note === 'string' ? meta.note : '',
            tagIds,
            sourceUrl: typeof meta.url === 'string' ? meta.url : null,
          });
          if (outcome.status === 'imported') imported.push(outcome.asset);
          else if (outcome.status === 'duplicate') {
            skipped.push({ filename: displayName, reason: 'duplicate' });
          } else {
            failed.push({ filename: displayName, reason: outcome.reason });
          }
        } catch (e) {
          failed.push({
            filename: displayName,
            reason: e instanceof Error ? e.message : String(e),
          });
        }
      }

      finishTask(taskId, 'done', `导入 ${imported.length}，跳过 ${skipped.length}，失败 ${failed.length}`);
      return reply.code(200).send(ok({ imported, skipped, failed }));
    } catch (err) {
      finishTask(taskId, 'failed', undefined, err instanceof Error ? err.message : String(err));
      if (err instanceof ApiError) throw err;
      throw ApiError.badRequest(err instanceof Error ? err.message : '采集导入失败');
    } finally {
      for (const p of tmpFiles) void rm(p, { force: true }).catch(() => undefined);
    }
  });
}

function pipelineAsync(src: NodeJS.ReadableStream, dst: NodeJS.WritableStream): Promise<void> {
  return new Promise((resolve, reject) => {
    src.on('error', reject);
    dst.on('error', reject);
    dst.on('finish', () => resolve());
    src.pipe(dst);
  });
}
