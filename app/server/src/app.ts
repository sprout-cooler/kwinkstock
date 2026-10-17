/**
 * Fastify 应用装配。
 *  - 所有业务路由挂在 /api 前缀下（网关前缀由网关转发）
 *  - 静态托管 app/web/dist（存在才启用）+ SPA history fallback
 *  - 统一错误处理 → 契约包络
 */
import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { config } from './config.js';
import { ApiError, type ErrorCode } from './lib/envelope.js';
import { registerIdentity } from './lib/identity.js';
import { registerSystemRoutes } from './modules/system.js';
import { registerAssetRoutes } from './modules/assets.js';
import { registerTagRoutes } from './modules/tags.js';
import { registerSmartFolderRoutes } from './modules/smart-folders.js';
import { registerScanRoutes } from './modules/scan.js';
import { registerTaskRoutes } from './modules/tasks.js';
import { registerUploadRoutes } from './modules/upload.js';
import { registerCollectorRoutes } from './modules/collector.js';

export interface BuildAppOptions {
  logger?: boolean;
}

export async function buildApp(opts: BuildAppOptions = {}): Promise<FastifyInstance> {
  const app = Fastify({
    logger: opts.logger === false
      ? false
      : {
          level: process.env.LOG_LEVEL ?? 'info',
          base: { app: 'kwinkstock', version: config.appVersion },
        },
    // 素材可能很大，放开 body 限制由各路由自行控制
    bodyLimit: 16 * 1024 * 1024,
    trustProxy: true,
  });

  /* ---- CORS：浏览器插件采集需要跨域 ---- */
  const origins = config.corsOrigins.length > 0 ? config.corsOrigins : true;
  await app.register(cors, {
    origin: origins,
    credentials: false,
    methods: ['GET', 'POST', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'X-Collector-Token',
      'X-Trim-Userid',
      'X-Trim-Isadmin',
      'X-Trim-Username',
      'Range',
    ],
    exposedHeaders: ['Content-Range', 'Content-Length', 'Accept-Ranges', 'Content-Disposition'],
  });

  /* ---- multipart ---- */
  await app.register(multipart, {
    limits: {
      fileSize: 4 * 1024 * 1024 * 1024,
      files: 64,
      fields: 32,
    },
  });

  /* ---- 网关身份 ---- */
  registerIdentity(app);

  /* ---- 业务路由 ---- */
  await registerSystemRoutes(app);
  await registerAssetRoutes(app);
  await registerTagRoutes(app);
  await registerSmartFolderRoutes(app);
  await registerScanRoutes(app);
  await registerTaskRoutes(app);
  await registerUploadRoutes(app);
  await registerCollectorRoutes(app);

  /* ---- 静态资源 + SPA fallback ---- */
  const webRoot = config.webRoot;
  const hasWeb = fs.existsSync(webRoot) && fs.existsSync(path.join(webRoot, 'index.html'));
  if (hasWeb) {
    await app.register(fastifyStatic, {
      root: webRoot,
      prefix: '/',
      index: ['index.html'],
      wildcard: false,
      // 不缓存 index.html，静态资源长缓存由前端构建产物名保证
      setHeaders(res, filePath) {
        if (filePath.endsWith('index.html')) {
          res.header('Cache-Control', 'no-cache');
        } else if (/\.[0-9a-f]{8,}\./i.test(path.basename(filePath))) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
    app.log.info({ webRoot }, '静态资源已启用');
  } else {
    app.log.warn({ webRoot }, '未找到前端构建产物，仅提供 API');
  }

  /* ---- 404 / 错误统一处理 ---- */
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0] ?? '';
    // SPA history 路由：非 /api 的 GET 回 index.html
    if (!url.startsWith('/api') && (req.method === 'GET' || req.method === 'HEAD') && hasWeb) {
      const indexPath = path.join(webRoot, 'index.html');
      if (fs.existsSync(indexPath)) {
        reply.header('Content-Type', 'text/html; charset=utf-8');
        reply.header('Cache-Control', 'no-cache');
        return reply.send(fs.readFileSync(indexPath));
      }
    }
    return reply
      .code(404)
      .send({ ok: false, error: { code: 'NOT_FOUND', message: `接口不存在: ${req.method} ${url}` } });
  });

  app.setErrorHandler((err: unknown, req, reply) => {
    if (err instanceof ApiError) {
      return reply
        .code(err.status)
        .send({ ok: false, error: { code: err.code as ErrorCode, message: err.message } });
    }
    const e = err as { statusCode?: number; message?: string };
    const status = typeof e.statusCode === 'number' ? e.statusCode : 500;
    const message = typeof e.message === 'string' ? e.message : '未知错误';
    if (status === 413) {
      return reply.code(413).send({ ok: false, error: { code: 'BAD_REQUEST', message: '文件过大' } });
    }
    if (status >= 400 && status < 500) {
      return reply
        .code(status)
        .send({ ok: false, error: { code: 'BAD_REQUEST', message } });
    }
    req.log.error({ err }, '未处理异常');
    return reply
      .code(500)
      .send({ ok: false, error: { code: 'INTERNAL', message: '服务器内部错误' } });
  });

  return app;
}
