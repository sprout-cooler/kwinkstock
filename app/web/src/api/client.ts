// 统一 API client:fetch 封装 + 解包 {ok,data}/{ok,error} + 错误 toast。
import { toast } from '@/stores/toast'

/**
 * API 基址解析。
 *
 * ⚠️ 经 fnOS 统一网关访问时页面挂在 /app/<appname>/ 下，页内请求【必须用相对路径】
 *    `api/xxx` 而不是 `/api/xxx` —— 根相对会绕过网关前缀打到门户根，
 *    结果是 HTML 404 → 页面白屏（fnOS 金标准 C4）。
 *    base 由服务端在 index.html 里注入的 <base href> 决定，这里不硬编码。
 *
 * 本地 dev（vite dev server，无 base 注入）与直连 TCP 时，
 * 页面就位于根，<base href> 为 "/"，相对路径同样正确。
 */
const BASE = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '')

/** 去掉开头的 /，交给 base 去解析前缀，避免绕过网关 */
function rel(path: string): string {
  return path.startsWith('/') ? path.slice(1) : path
}

export class ApiError extends Error {
  code: string
  status: number
  constructor(code: string, message: string, status: number) {
    super(message)
    this.name = 'ApiError'
    this.code = code
    this.status = status
  }
}

function buildQuery(params?: Record<string, unknown>): string {
  if (!params) return ''
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null || v === '') continue
    if (Array.isArray(v)) {
      if (v.length === 0) continue
      sp.set(k, v.join(','))
    } else if (typeof v === 'boolean') {
      sp.set(k, v ? '1' : '0')
    } else {
      sp.set(k, String(v))
    }
  }
  const s = sp.toString()
  return s ? `?${s}` : ''
}

async function request<T>(
  method: string,
  path: string,
  opts: { query?: Record<string, unknown>; body?: unknown; raw?: boolean; silent?: boolean; requireEnvelope?: boolean } = {},
): Promise<T> {
  const url = `${BASE}${rel(path)}${buildQuery(opts.query)}`
  const init: RequestInit = { method, headers: {} }
  if (opts.body !== undefined) {
    if (opts.body instanceof FormData) {
      init.body = opts.body
    } else {
      ;(init.headers as Record<string, string>)['Content-Type'] = 'application/json'
      init.body = JSON.stringify(opts.body)
    }
  }

  let res: Response
  try {
    res = await fetch(url, init)
  } catch (e) {
    const err = new ApiError('NETWORK', '无法连接后端服务,请确认服务已启动', 0)
    if (!opts.silent) toast.error(err.message)
    throw err
  }

  // 二进制(缩略图 / 原文件 / 流)原样返回
  if (opts.raw) {
    if (!res.ok) throw new ApiError('HTTP_' + res.status, `请求失败(${res.status})`, res.status)
    return res as unknown as T
  }

  let payload: any = null
  const text = await res.text()
  if (text) {
    try {
      payload = JSON.parse(text)
    } catch {
      payload = null
    }
  }

  if (!payload || typeof payload !== 'object') {
    const e = new ApiError('BAD_RESPONSE', `后端返回了非预期内容(${res.status})`, res.status)
    if (!opts.silent) toast.error(e.message)
    throw e
  }

  if (payload.ok === true) return payload.data as T

  if (payload.ok === false) {
    const err = new ApiError(payload.error?.code || 'UNKNOWN', payload.error?.message || '请求失败', res.status)
    if (!opts.silent) toast.error(err.message)
    throw err
  }

  // 容错:个别端点(如 /api/health)可能未包 {ok,data},此处按裸数据体处理,避免整页崩掉。
  if (!Array.isArray(payload) && !opts.requireEnvelope) return payload as T

  const e = new ApiError('BAD_ENVELOPE', `响应缺少 {ok,data} 包络(${res.status})`, res.status)
  if (!opts.silent) toast.error(e.message)
  throw e
}

export const api = {
  get: <T>(path: string, query?: Record<string, unknown>, silent = false) =>
    request<T>('GET', path, { query, silent }),
  post: <T>(path: string, body?: unknown, query?: Record<string, unknown>, silent = false) =>
    request<T>('POST', path, { body, query, silent }),
  patch: <T>(path: string, body?: unknown, silent = false) => request<T>('PATCH', path, { body, silent }),
  del: <T>(path: string, query?: Record<string, unknown>, silent = false) =>
    request<T>('DELETE', path, { query, silent }),
  raw: (path: string, query?: Record<string, unknown>) =>
    request<Response>('GET', path, { query, raw: true }),
  fetchRaw: (path: string, query?: Record<string, unknown>) => request<Response>('GET', path, { query, raw: true }),
}

/**
 * 资源直链(缩略图 / 播放器 / 原文件),带缓存指纹。
 * 同样走相对路径解析(base 决定前缀),否则经网关访问时图片会 404。
 */
export function assetUrl(path: string, query?: Record<string, unknown>) {
  return `${BASE}${rel(path)}${buildQuery(query)}`
}

export function thumbUrl(id: string, v: 320 | 1280, updatedAt?: string) {
  return assetUrl(`/api/assets/${id}/thumb`, { v, r: updatedAt })
}

export function streamUrl(id: string, proxy = true) {
  return assetUrl(`/api/assets/${id}/stream`, { proxy: proxy ? 1 : 0 })
}

export function rawUrl(id: string) {
  return assetUrl(`/api/assets/${id}/raw`)
}

export { BASE as API_BASE }
