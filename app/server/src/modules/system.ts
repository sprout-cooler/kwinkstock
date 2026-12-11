/**
 * 系统模块：GET/PATCH /api/settings（契约 §系统）
 * 以及采集 Token 的网关身份侧接口见 modules/collector.ts
 */
import type { FastifyInstance } from 'fastify';
import { config } from '../config.js';
import { ApiError, ok } from '../lib/envelope.js';
import { ffmpegAvailable } from '../lib/ffmpeg.js';
import { getSqlite, hasFts5 } from '../db/index.js';
import { libraryReady, getScanStatus } from '../lib/scanner.js';
import {
  loadSettings,
  patchSettings,
  type AppSettings,
  type StatusMeta,
} from '../lib/settings-store.js';
import { queueStats } from '../lib/thumb-queue.js';
import { checkUpdate } from '../lib/update-check.js';

const startedAt = Date.now();

export interface HealthJson {
  version: string;
  uptimeSec: number;
  /** 契约定义为 "ok"；DB 打不开时返回 "error" 供前端/网关判断 */
  db: 'ok' | 'error';
  fts5: boolean;
  ffmpeg: boolean;
  libraryRoot: string;
  libraryReady: boolean;
}

/** ffmpeg 可用性缓存（避免每次 health 都 spawn） */
let ffmpegCache: { at: number; value: boolean } | null = null;
async function ffmpegOk(): Promise<boolean> {
  if (ffmpegCache && Date.now() - ffmpegCache.at < 30_000) return ffmpegCache.value;
  const value = await ffmpegAvailable();
  ffmpegCache = { at: Date.now(), value };
  return value;
}

function dbOk(): boolean {
  try {
    getSqlite().prepare('SELECT 1').get();
    return true;
  } catch {
    return false;
  }
}

export async function registerSystemRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/health', async (): Promise<HealthJson> => ({
    version: config.appVersion,
    uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    db: dbOk() ? 'ok' : 'error',
    fts5: hasFts5(),
    ffmpeg: await ffmpegOk(),
    libraryRoot: config.libraryRoot,
    libraryReady: libraryReady(),
  }));

  /**
   * 检查更新：服务端代理 Gitee releases/latest。
   * 前端 CSP 是 connect-src 'self'，不能直连外部，必须由服务端代取；
   * 取不到更新源时仍返回扁平 ok:false 对象（HTTP 200），前端降级为「请到应用中心更新」。
   */
  app.get('/api/update-check', async () => checkUpdate());

  app.get('/api/settings', async () => ok(loadSettings()));

  app.patch('/api/settings', async (req) => {
    const body = req.body as Partial<AppSettings> | null | undefined;
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      throw ApiError.badRequest('请求体必须是对象');
    }
    const allowed = new Set([
      'statuses',
      'statusesMeta',
      'scanIntervalMin',
      'transcode',
      'proxyMaxGb',
      'thumbQuality',
    ]);
    for (const k of Object.keys(body)) {
      if (!allowed.has(k)) throw ApiError.badRequest(`未知设置字段: ${k}`);
    }
    if (body.statusesMeta !== undefined && !Array.isArray(body.statusesMeta)) {
      throw ApiError.badRequest('statusesMeta 必须是数组');
    }
    if (body.transcode !== undefined) {
      const t = body.transcode as unknown as Record<string, unknown>;
      for (const k of Object.keys(t)) {
        if (!['enabled', 'maxHeight', 'crf'].includes(k)) {
          throw ApiError.badRequest(`未知 transcode 字段: ${k}`);
        }
      }
    }
    return ok(patchSettings(body));
  });

  /** 运维视图：扫描状态 + 队列水位（不属契约，前端可用可不用） */
  app.get('/api/system/queues', async () =>
    ok({
      scan: getScanStatus(),
      thumbs: queueStats(),
      dataDir: config.dataDir,
      dataDirDegraded: config.dataDirDegraded,
      statuses: loadSettings().statuses.map((k) => k),
      statusMeta: loadSettings().statusesMeta as StatusMeta[],
    }),
  );
}
