/**
 * 网关身份注入（契约 §通用约定）：
 * 从请求头 X-Trim-Userid / X-Trim-Isadmin / X-Trim-Username 读取，挂到 request.gw。
 * 个人单用户，仅记录日志，不建账号体系。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';

export interface GatewayIdentity {
  userId: string | null;
  username: string | null;
  isAdmin: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    gw: GatewayIdentity;
  }
}

function header(req: FastifyRequest, name: string): string | null {
  const v = req.headers[name.toLowerCase()];
  if (Array.isArray(v)) return v[0] ?? null;
  return typeof v === 'string' && v !== '' ? v : null;
}

export function readIdentity(req: FastifyRequest): GatewayIdentity {
  const isAdminRaw = header(req, 'x-trim-isadmin');
  return {
    userId: header(req, 'x-trim-userid'),
    username: header(req, 'x-trim-username'),
    isAdmin: isAdminRaw === '1' || isAdminRaw?.toLowerCase() === 'true',
  };
}

/**
 * 注册 onRequest 钩子，把身份挂到 request.gw。
 * 注意：不使用 decorateRequest（Fastify 5 禁止引用类型装饰器，且 getter 会导致赋值失败）。
 */
export function registerIdentity(app: FastifyInstance): void {
  app.addHook('onRequest', async (req) => {
    req.gw = readIdentity(req);
  });
}

/** 记录一条操作日志 */
export function logOp(
  req: FastifyRequest,
  action: string,
  targetId: string | null,
  detail?: unknown,
): void {
  req.log.info({ action, targetId, detail, userId: req.gw?.userId ?? null }, 'op');
}

/** 统一错误响应（契约包络） */
export function sendError(reply: FastifyReply, status: number, code: string, message: string): FastifyReply {
  return reply.code(status).send({ ok: false, error: { code, message } });
}
