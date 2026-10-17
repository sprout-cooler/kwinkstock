import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { assetApi } from '@/api'
import { toast } from './toast'
import type { Asset, AssetListQuery, AssetKind, SmartQuery } from '@/api/types'

export interface FilterState {
  kind: AssetKind | ''
  tags: string[] // AND
  excludeTags: string[]
  ratingMin: number
  status: string
  q: string
  minWidth: number
  minHeight: number
  minDurationMs: number
  maxDurationMs: number
  from: string // yyyy-mm-dd
  to: string
  sourceOnly: boolean
  trash: boolean
  sort: NonNullable<AssetListQuery['sort']>
  order: 'asc' | 'desc'
}

function emptyFilter(): FilterState {
  return {
    kind: '',
    tags: [],
    excludeTags: [],
    ratingMin: 0,
    status: '',
    q: '',
    minWidth: 0,
    minHeight: 0,
    minDurationMs: 0,
    maxDurationMs: 0,
    from: '',
    to: '',
    sourceOnly: false,
    trash: false,
    sort: 'importedAt',
    order: 'desc',
  }
}

export const useAssetStore = defineStore('assets', () => {
  const items = ref<Asset[]>([])
  const nextCursor = ref<string | null>(null)
  const loading = ref(false)
  const loadingMore = ref(false)
  const error = ref<string | null>(null)
  const filter = ref<FilterState>(emptyFilter())
  const selectionMode = ref(false)
  const selected = ref<Set<string>>(new Set())
  const activeId = ref<string | null>(null)
  const pageSize = 48

  let seq = 0
  async function fetchList(reset = true) {
    const my = ++seq
    if (reset) {
      loading.value = true
      nextCursor.value = null
    } else {
      loadingMore.value = true
    }
    error.value = null
    try {
      const q = toQuery(reset ? null : nextCursor.value)
      const page = await assetApi.list(q)
      if (my !== seq) return
      items.value = reset ? page.items : [...items.value, ...page.items]
      nextCursor.value = page.nextCursor
    } catch (e: any) {
      if (my !== seq) return
      error.value = e?.message || '加载失败'
      if (reset) items.value = []
    } finally {
      if (my === seq) {
        loading.value = false
        loadingMore.value = false
      }
    }
  }

  function toQuery(cursor: string | null): AssetListQuery {
    const f = filter.value
    return {
      kind: f.kind,
      tag: f.tags,
      excludeTag: f.excludeTags,
      ratingMin: f.ratingMin || undefined,
      status: f.status,
      q: f.q.trim() || undefined,
      minWidth: f.minWidth || undefined,
      minHeight: f.minHeight || undefined,
      minDurationMs: f.minDurationMs || undefined,
      maxDurationMs: f.maxDurationMs || undefined,
      from: f.from ? new Date(f.from + 'T00:00:00').toISOString() : undefined,
      to: f.to ? new Date(f.to + 'T23:59:59').toISOString() : undefined,
      source: f.sourceOnly || undefined,
      trash: f.trash || undefined,
      sort: f.sort,
      order: f.order,
      limit: pageSize,
      cursor: cursor || undefined,
    }
  }

  function currentQuery(): AssetListQuery {
    const f = filter.value
    return {
      kind: f.kind || undefined,
      tag: f.tags.length ? f.tags : undefined,
      excludeTag: f.excludeTags.length ? f.excludeTags : undefined,
      ratingMin: f.ratingMin || undefined,
      status: f.status || undefined,
      q: f.q.trim() || undefined,
      minWidth: f.minWidth || undefined,
      minHeight: f.minHeight || undefined,
      minDurationMs: f.minDurationMs || undefined,
      maxDurationMs: f.maxDurationMs || undefined,
      from: f.from ? new Date(f.from + 'T00:00:00').toISOString() : undefined,
      to: f.to ? new Date(f.to + 'T23:59:59').toISOString() : undefined,
      source: f.sourceOnly || undefined,
      trash: f.trash || undefined,
      sort: f.sort,
      order: f.order,
    }
  }

  function currentSmartQuery(): SmartQuery {
    const { sort, order, ...rest } = currentQuery()
    void sort
    void order
    return rest
  }

  /**
   * 用一份列表筛选条件覆盖当前筛选。
   * 注意契约里的字段名是 excludeTag / source,本地 FilterState 用 excludeTags / sourceOnly,这里做一次映射。
   */
  function applyQuery(q: AssetListQuery | null) {
    const src = q || {}
    filter.value = {
      ...emptyFilter(),
      kind: (src.kind as AssetKind | '') ?? '',
      tags: src.tag ? [...src.tag] : [],
      excludeTags: src.excludeTag ? [...src.excludeTag] : [],
      ratingMin: src.ratingMin || 0,
      status: src.status || '',
      q: src.q || '',
      minWidth: src.minWidth || 0,
      minHeight: src.minHeight || 0,
      minDurationMs: src.minDurationMs || 0,
      maxDurationMs: src.maxDurationMs || 0,
      from: src.from ? toDateInput(src.from) : '',
      to: src.to ? toDateInput(src.to) : '',
      sourceOnly: !!src.source,
      trash: !!src.trash,
      sort: src.sort || 'importedAt',
      order: src.order || 'desc',
    }
  }

  /** ISO → yyyy-mm-dd(输入框用) */
  function toDateInput(iso: string) {
    const d = new Date(iso)
    if (isNaN(d.getTime())) return ''
    const p = (x: number) => String(x).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
  }

  function reset() {
    filter.value = emptyFilter()
    fetchList(true)
  }

  function reload() {
    return fetchList(true)
  }

  async function loadMore() {
    if (!nextCursor.value || loadingMore.value) return
    await fetchList(false)
  }

  /* ---------- 选中 ---------- */
  function toggleSelect(id: string, additive = true) {
    if (!selectionMode.value && !additive) selectionMode.value = true
    const next = new Set(selected.value)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    selected.value = next
  }

  function selectAllVisible() {
    selected.value = new Set(items.value.map((a) => a.id))
  }

  function clearSelection() {
    selected.value = new Set()
  }

  function exitSelection() {
    selectionMode.value = false
    clearSelection()
  }

  function isSelected(id: string) {
    return selected.value.has(id)
  }

  /* ---------- 单素材操作 ---------- */
  const active = computed(() => items.value.find((a) => a.id === activeId.value) || null)

  function upsert(asset: Asset) {
    const i = items.value.findIndex((a) => a.id === asset.id)
    if (i >= 0) items.value[i] = asset
    else items.value.unshift(asset)
  }

  async function patchAsset(id: string, body: { rating?: number; status?: string; name?: string; note?: string }) {
    const updated = await assetApi.patch(id, body)
    upsert(updated)
    return updated
  }

  async function setRating(id: string, rating: number) {
    return patchAsset(id, { rating })
  }

  async function setStatus(id: string, status: string) {
    return patchAsset(id, { status })
  }

  async function setNote(id: string, note: string) {
    return patchAsset(id, { note })
  }

  async function softDelete(ids: string[]) {
    for (const id of ids) await assetApi.remove(id)
    items.value = items.value.filter((a) => !ids.includes(a.id))
    clearSelection()
  }

  async function restore(ids: string[]) {
    await assetApi.restore(ids)
    if (filter.value.trash) {
      items.value = items.value.filter((a) => !ids.includes(a.id))
    } else {
      for (const id of ids) {
        const i = items.value.findIndex((a) => a.id === id)
        if (i >= 0) items.value[i] = { ...items.value[i], deleted: false }
      }
    }
    clearSelection()
    toast.success(`已还原 ${ids.length} 个素材`)
  }

  /** 彻底删除 = 仅从库里移除数据库记录,绝不删除用户磁盘文件 */
  async function purgeRecords(ids: string[]) {
    await assetApi.batch({ ids, op: 'delete' })
    items.value = items.value.filter((a) => !ids.includes(a.id))
    clearSelection()
  }

  async function batchTag(ids: string[], tagIds: string[], remove = false) {
    const r = await assetApi.batch({ ids, op: remove ? 'untag' : 'tag', tagIds })
    toast.success(`已${remove ? '移除' : '添加'}标签,影响 ${r.affected} 项`)
    reload()
  }

  async function batchRating(ids: string[], rating: number) {
    const r = await assetApi.batch({ ids, op: 'rating', rating })
    toast.success(`已批量评分,影响 ${r.affected} 项`)
    reload()
  }

  async function batchStatus(ids: string[], status: string) {
    const r = await assetApi.batch({ ids, op: 'status', status })
    toast.success(`已批量改状态,影响 ${r.affected} 项`)
    reload()
  }

  async function batchDelete(ids: string[]) {
    const r = await assetApi.batch({ ids, op: 'delete' })
    toast.success(`已移入回收站,影响 ${r.affected} 项`)
    reload()
    clearSelection()
  }

  async function batchRestore(ids: string[]) {
    const r = await assetApi.batch({ ids, op: 'restore' })
    toast.success(`已还原,影响 ${r.affected} 项`)
    reload()
    clearSelection()
  }

  async function rethumb(id: string) {
    const r = await assetApi.rethumb(id)
    toast.success(`已入队重建缩略图(任务 ${r.taskId.slice(0, 8)})`)
  }

  return {
    items,
    nextCursor,
    loading,
    loadingMore,
    error,
    filter,
    selectionMode,
    selected,
    activeId,
    active,
    fetchList,
    reload,
    loadMore,
    applyQuery,
    reset,
    toQuery,
    currentQuery,
    currentSmartQuery,
    toggleSelect,
    selectAllVisible,
    clearSelection,
    exitSelection,
    isSelected,
    upsert,
    patchAsset,
    setRating,
    setStatus,
    setNote,
    softDelete,
    restore,
    purgeRecords,
    batchTag,
    batchRating,
    batchStatus,
    batchDelete,
    batchRestore,
    rethumb,
    selectedCount: computed(() => selected.value.size),
    hasMore: computed(() => !!nextCursor.value),
    isEmpty: computed(() => !loading.value && items.value.length === 0),
    filterActive: computed(() => {
      const f = filter.value
      const d = emptyFilter()
      return JSON.stringify({ ...f, q: f.q.trim() }) !== JSON.stringify(d)
    }),
  }
})
