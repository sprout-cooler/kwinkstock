/**
 * 统一响应包络（契约 §通用约定）：
 *   成功 { ok: true,  data }
 *   失败 { ok: false, error: { code, message } }
 */

export type ErrorCode =
  | 'BAD_REQUEST'
  | 'UNAUTHORIZED'
  | 'FORBIDDEN'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'TOO_MANY_REQUESTS'
  | 'INTERNAL'
  | 'UNAVAILABLE';

/** 带 HTTP 状态码的业务异常 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;

  constructor(code: ErrorCode, message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.status = status;
  }

  static badRequest(message: string): ApiError {
    return new ApiError('BAD_REQUEST', message, 400);
  }
  static unauthorized(message = '未授权'): ApiError {
    return new ApiError('UNAUTHORIZED', message, 401);
  }
  static forbidden(message = '禁止访问'): ApiError {
    return new ApiError('FORBIDDEN', message, 403);
  }
  static notFound(message = '资源不存在'): ApiError {
    return new ApiError('NOT_FOUND', message, 404);
  }
  static conflict(message: string): ApiError {
    return new ApiError('CONFLICT', message, 409);
  }
  static internal(message = '服务器内部错误'): ApiError {
    return new ApiError('INTERNAL', message, 500);
  }
}

export interface Envelope<T> {
  ok: true;
  data: T;
}

export interface ErrorEnvelope {
  ok: false;
  error: { code: ErrorCode; message: string };
}

export function ok<T>(data: T): Envelope<T> {
  return { ok: true, data };
}

export function fail(code: ErrorCode, message: string): ErrorEnvelope {
  return { ok: false, error: { code, message } };
}
