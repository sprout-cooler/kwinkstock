// 契约接口封装。字段名严格对齐 docs/api-contract.md。
import { api } from './client'
import type {
  Asset,
  AssetListQuery,
  AssetVersion,
  CollectorToken,
  HealthInfo,
  Page,
  ScanStatus,
  Settings,
  SmartFolder,
  SmartQuery,
  Tag,
  TaskItem,
  TaskPage,
} from './types'

/* ---------------- 系统 ---------------- */
export const healthApi = {
  get: (silent = true) => api.get<HealthInfo>('/api/health', undefined, silent),
}

export const settingsApi = {
  get: () => api.get<Settings>('/api/settings'),
  patch: (body: Partial<Settings>) => api.patch<Settings>('/api/settings', body),
}

/* ---------------- 素材 ---------------- */
function toAssetQuery(q: AssetListQuery): Record<string, unknown> {
  return {
    kind: q.kind || undefined,
    tag: q.tag && q.tag.length ? q.tag : undefined,
    excludeTag: q.excludeTag && q.excludeTag.length ? q.excludeTag : undefined,
    ratingMin: q.ratingMin || undefined,
    status: q.status || undefined,
    q: q.q || undefined,
    minWidth: q.minWidth || undefined,
    minHeight: q.minHeight || undefined,
    minDurationMs: q.minDurationMs || undefined,
    maxDurationMs: q.maxDurationMs || undefined,
    from: q.from || undefined,
    to: q.to || undefined,
    source: q.source ? 1 : undefined,
    trash: q.trash ? 1 : undefined,
    sort: q.sort || 'importedAt',
    order: q.order || 'desc',
    limit: q.limit,
    cursor: q.cursor,
  }
}

export const assetApi = {
  list: (q: AssetListQuery) => api.get<Page<Asset>>('/api/assets', toAssetQuery(q)),
  get: (id: string) => api.get<Asset>(`/api/assets/${id}`),
  patch: (id: string, body: { rating?: number; status?: string; name?: string; note?: string }) =>
    api.patch<Asset>(`/api/assets/${id}`, body),
  remove: (id: string) => api.del<{ id: string }>(`/api/assets/${id}`),
  restore: (ids: string[]) => api.post<{ affected?: number } | unknown>('/api/assets/restore', { ids }),
  batch: (body: {
    ids?: string[]
    op: 'tag' | 'untag' | 'rating' | 'status' | 'delete' | 'restore'
    tagIds?: string[]
    rating?: number
    status?: string
    all?: boolean
    filter?: AssetListQuery
  }) => api.post<{ affected: number }>('/api/assets/batch', body),
  rethumb: (id: string) => api.post<{ taskId: string }>(`/api/assets/${id}/rethumb`),
  versions: (id: string) => api.get<{ items: AssetVersion[] }>(`/api/assets/${id}/versions`),
  addVersion: (id: string, path: string) =>
    api.post<{ items?: AssetVersion[] } | unknown>(`/api/assets/${id}/versions`, { path }),
  move: (ids: string[], toDir: string) => api.post<{ affected?: number }>('/api/assets/move', { ids, toDir }),
  addTags: (id: string, tagIds: string[]) => api.post<unknown>(`/api/assets/${id}/tags`, { tagIds }),
  removeTag: (id: string, tagId: string) => api.del<unknown>(`/api/assets/${id}/tags/${tagId}`),
  upload: (files: File[], opts: { tagIds?: string[]; note?: string } = {}) => {
    const fd = new FormData()
    for (const f of files) fd.append('files', f)
    if (opts.tagIds?.length) fd.append('tagIds', opts.tagIds.join(','))
    if (opts.note) fd.append('note', opts.note)
    return api.post<{ items: Asset[] }>('/api/upload', fd)
  },
}

/* ---------------- 标签 ---------------- */
export const tagApi = {
  list: () => api.get<{ items: Tag[] }>('/api/tags'),
  create: (name: string, color: string) => api.post<{ items?: Tag[] } | Tag>('/api/tags', { name, color }),
  patch: (id: string, body: { name?: string; color?: string }) => api.patch<Tag>(`/api/tags/${id}`, body),
  remove: (id: string) => api.del<{ id: string }>(`/api/tags/${id}`),
}

/* ---------------- 智能文件夹 ---------------- */
export const smartFolderApi = {
  list: () => api.get<{ items: SmartFolder[] }>('/api/smart-folders'),
  create: (name: string, query: SmartQuery, icon?: string) =>
    api.post<SmartFolder>('/api/smart-folders', { name, query, icon }),
  patch: (id: string, body: { name?: string; query?: SmartQuery; icon?: string }) =>
    api.patch<SmartFolder>(`/api/smart-folders/${id}`, body),
  remove: (id: string) => api.del<{ id: string }>(`/api/smart-folders/${id}`),
}

/* ---------------- 扫描 ---------------- */
export const scanApi = {
  start: (full?: boolean) => api.post<{ taskId: string }>('/api/scan', { full: !!full }),
  status: () => api.get<ScanStatus>('/api/scan/status', undefined, true),
}

/* ---------------- 任务 ---------------- */
export const taskApi = {
  list: () => api.get<TaskPage>('/api/tasks', undefined, true),
  retry: (id: string) => api.post<{ id: string }>(`/api/tasks/${id}/retry`),
  clear: () => api.post<{ affected?: number }>('/api/tasks/clear'),
}

/* ---------------- 采集 Token ---------------- */
export const collectorApi = {
  token: () => api.get<CollectorToken>('/api/collector/token'),
  rotate: () => api.post<CollectorToken>('/api/collector/token/rotate'),
  revoke: () => api.del<{ ok?: boolean }>('/api/collector/token'),
  tags: () => api.get<{ items: { id: string; name: string; color: string }[] }>('/api/collector/tags'),
  ping: async (token: string) => {
    // 用 Bearer 头手动发一次,不走统一 client(需要自定义头且返回非包络)
    // ⚠️ 必须用相对路径:经网关访问时 /api/... 会绕过 /app/<appname>/ 前缀打到门户根
    const base = (import.meta.env.VITE_API_BASE ?? '').replace(/\/$/, '')
    const res = await fetch(`${base}api/collector/ping`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) throw new Error(`连通性测试失败 (HTTP ${res.status})`)
    return res.json()
  },
}

export type { AssetListQuery, TaskItem }
