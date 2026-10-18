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
import { injectBaseHref, resolveBaseFor } from './lib/gateway-prefix.js';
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
  /* ---- 业务路由 ----
   *
   * ⚠️ 网关前缀：fnOS 统一网关【不剥离】gatewayPrefix，后端收到的 url 就是
   *    /app/kwinkstock/api/xxx。用 `prefix` 把整组路由包进子作用域，Fastify
   *    会为每个路由生成带前缀的副本 —— 这是官方支持的唯一可靠做法
   *    （onRequest 改 req.url / raw.url 实测都无效，见下方注释）。
   *
   * 同时保留无前缀版本，供直连 TCP（第三方 NAS / 本地开发）使用。
   */
  const apiPrefix = config.gatewayPrefix.replace(/\/+$/, '');
  await app.register(async (scope) => {
    await registerSystemRoutes(scope as any);
    await registerAssetRoutes(scope as any);
    await registerTagRoutes(scope as any);
    await registerSmartFolderRoutes(scope as any);
    await registerScanRoutes(scope as any);
    await registerTaskRoutes(scope as any);
    await registerUploadRoutes(scope as any);
    await registerCollectorRoutes(scope as any);
  }, { prefix: apiPrefix });

  // 直连形态（第三方 NAS / 本地开发）：再注册一份不带前缀的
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

  /**
   * 网关前缀：见上方业务路由处的说明。
   * fnOS 网关【不剥离】前缀，后端收到的 url 就是 /app/kwinkstock/xxx。
   * 实现方式是 Fastify 官方的 `prefix` 注册选项（onRequest 改 req.url / raw.url
   * 实测都无效，Fastify 在钩子前就完成了路由查找）。
   */

  if (hasWeb) {
    // ⚠️ base 注入不能用 onSend 钩子做：@fastify/static 走 send-file 时 payload 是
    //    **Stream**（不是 Buffer/string），且 onSend 阶段 content-type 可能尚未写好，
    //    两条路都拿不到可改写的正文 —— 实测直连模式下 base 一直注入不进去。
    //
    // ⚠️ 首页路由必须【注册在 fastifyStatic 之前】：Fastify 按注册顺序匹配，
    //    static 的 index 会先吃掉 '/'，显式路由永远轮不到。
    const sendIndex = (req: any, reply: any) => {
      const indexPath = path.join(webRoot, 'index.html');
      if (!fs.existsSync(indexPath)) return reply.callNotFound();
      // req.url 即原始路径（未剥离），据此判断本次是经网关还是直连
      const rawPath = String(req.url ?? '/').split('?')[0] ?? '/';
      const base = resolveBaseFor(rawPath, config.gatewayPrefix);
      const html = injectBaseHref(fs.readFileSync(indexPath, 'utf8'), base);
      return reply
        .header('Content-Type', 'text/html; charset=utf-8')
        // 入口 HTML 必须每次回源：升级后浏览器若一直用缓存的旧 HTML，
        // 会继续引用旧哈希的 JS/CSS，导致「后端明明 200，前端却报离线」的假象。
        .header('Cache-Control', 'no-store, must-revalidate')
        .send(html);
    };

    // 首页：根路径（直连 TCP）
    app.get('/', sendIndex);

    // 静态资源：同时覆盖【带前缀】（经网关）与【无前缀】（直连 TCP）两种访问。
    //
    // ⚠️ @fastify/static 不能在同一实例上 register 两次 —— 第二次会抛
    //    `FST_ERR_DEC_ALREADY_PRESENT: The decorator 'sendFile' has already been added!`。
    //    解法：套一层 app.register(async scope => …) 的空作用域，让两次注册各自
    //    在独立的作用域实例上进行；prefix 由外层作用域传入。
    const staticHandler = {
      root: webRoot,
      index: false as const, // 首页由显式路由负责（要注入 base）
      wildcard: false,
      setHeaders(res: any, filePath: string) {
        const base = path.basename(filePath);
        /**
         * 缓存策略（实测踩过的坑）：
         *
         * ⚠️ 原判定 /\.[0-9a-f]{8,}\./i 匹配不到 Vite 产物名 —— 它要求「点 + 8位以上小写 hex + 点」，
         *    而 Vite 是 index-D2kFsddm.js（连字符 + 8位 base64url 风格哈希）。
         *    结果所有 JS/CSS 都落到默认 max-age=0 + etag，浏览器发条件请求拿 304。
         *
         * ⚠️ 304 对前端 fetch 是「无 body」的响应 → JSON.parse 失败 → 被判定成
         *    「后端离线」→ 界面报「后端未启动或无法访问」，极具迷惑性
         *    （实际后端日志里每个 API 都是 200）。
         *
         * 正确做法：带内容哈希的构建产物给 immutable 长缓存；其余（入口 HTML 等）强制 no-store。
         */
        if (/[.-][A-Za-z0-9_-]{8,}\.[a-z0-9]+$/.test(base)) {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        } else {
          res.header('Cache-Control', 'no-store, must-revalidate');
        }
      },
    };
    // 无前缀（直连 TCP）
    await app.register(async (scope) => {
      await scope.register(fastifyStatic, { ...staticHandler, prefix: '/' });
    });
    // 带前缀（经网关）
    await app.register(async (scope) => {
      await scope.register(fastifyStatic, { ...staticHandler, prefix: `${apiPrefix}/` });
    });
    // 带前缀的首页（/app/kwinkstock 与 /app/kwinkstock/）
    app.get(apiPrefix, sendIndex);
    app.get(`${apiPrefix}/`, sendIndex);

    app.log.info({ webRoot }, '静态资源已启用');
  } else {
    app.log.warn({ webRoot }, '未找到前端构建产物，仅提供 API');
  }

  /* ---- 404 / 错误统一处理 ---- */
  app.setNotFoundHandler((req, reply) => {
    const url = req.url.split('?')[0] ?? '';
    // 剥掉网关前缀再看是否为 API：经网关时 req.url 是 /app/kwinkstock/api/xxx
    const inner = url.startsWith(apiPrefix + '/')
      ? url.slice(apiPrefix.length) || '/'
      : url;
    // SPA history 路由：非 /api 的 GET 回 index.html（同样带 base 注入）
    if (!inner.startsWith('/api') && (req.method === 'GET' || req.method === 'HEAD') && hasWeb) {
      const indexPath = path.join(webRoot, 'index.html');
      if (fs.existsSync(indexPath)) {
        const html = injectBaseHref(
          fs.readFileSync(indexPath, 'utf8'),
          resolveBaseFor(url, config.gatewayPrefix),
        );
        reply.header('Content-Type', 'text/html; charset=utf-8');
        reply.header('Cache-Control', 'no-cache');
        return reply.send(html);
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
