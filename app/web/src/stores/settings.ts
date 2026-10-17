import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { settingsApi, scanApi, collectorApi } from '@/api'
import { toast } from './toast'
import type { Settings, StatusMeta, ScanStatus, CollectorToken } from '@/api/types'

const DEFAULT_STATUSES: StatusMeta[] = [
  { key: 'inbox', label: '待整理', color: '#6b7280' },
  { key: 'picked', label: '精选', color: '#22c55e' },
  { key: 'delivered', label: '已交付', color: '#4f8cff' },
]

export const useSettingsStore = defineStore('settings', () => {
  const settings = ref<Settings | null>(null)
  const loading = ref(false)
  const error = ref<string | null>(null)
  const scan = ref<ScanStatus | null>(null)
  const token = ref<CollectorToken | null>(null)
  const pingResult = ref<string | null>(null)

  async function load() {
    loading.value = true
    error.value = null
    try {
      settings.value = await settingsApi.get()
    } catch (e: any) {
      error.value = e?.message || '设置加载失败'
    } finally {
      loading.value = false
    }
  }

  async function save(body: Partial<Settings>) {
    settings.value = await settingsApi.patch(body)
    toast.success('设置已保存')
    return settings.value
  }

  async function addStatus(key: string, label: string, color: string) {
    const cur = settings.value
    if (!cur) return
    const meta = [...cur.statusesMeta, { key, label, color }]
    await save({ statusesMeta: meta, statuses: meta.map((m) => m.key) })
  }

  async function updateStatusMeta(key: string, patchBody: Partial<StatusMeta>) {
    const cur = settings.value
    if (!cur) return
    const meta = cur.statusesMeta.map((m) => (m.key === key ? { ...m, ...patchBody } : m))
    await save({ statusesMeta: meta })
  }

  async function removeStatus(key: string) {
    const cur = settings.value
    if (!cur) return
    const meta = cur.statusesMeta.filter((m) => m.key !== key)
    await save({ statusesMeta: meta, statuses: meta.map((m) => m.key) })
  }

  function statusLabel(key: string) {
    const m = settings.value?.statusesMeta.find((s) => s.key === key)
    return m?.label || key
  }

  function statusColor(key: string) {
    const m = settings.value?.statusesMeta.find((s) => s.key === key)
    return m?.color || '#6b7280'
  }

  const statusOptions = computed<StatusMeta[]>(() => settings.value?.statusesMeta?.length ? settings.value.statusesMeta : DEFAULT_STATUSES)

  async function refreshScan() {
    try {
      scan.value = await scanApi.status()
    } catch {
      scan.value = null
    }
  }

  async function startScan(full: boolean) {
    const r = await scanApi.start(full)
    toast.success(full ? '已触发全量扫描' : '已触发增量扫描')
    await refreshScan()
    return r.taskId
  }

  async function loadToken() {
    try {
      token.value = await collectorApi.token()
    } catch (e: any) {
      error.value = e?.message || '采集 Token 获取失败'
    }
  }

  async function rotateToken() {
    token.value = await collectorApi.rotate()
    toast.success('Token 已轮换,旧 Token 立即失效')
  }

  async function revokeToken() {
    await collectorApi.revoke()
    token.value = null
    toast.success('Token 已吊销')
  }

  async function testPing() {
    if (!token.value?.token) return
    try {
      const r = await collectorApi.ping(token.value.token)
      pingResult.value = `连通正常 · ${r.app} v${r.version}`
      toast.success('采集 Token 连通性测试通过')
    } catch (e: any) {
      const msg: string = e?.message || '测试失败'
      pingResult.value = msg
      toast.error(msg)
    }
  }

  const apiBase = computed(() => {
    const b = import.meta.env.VITE_API_BASE
    if (b) return `${b.replace(/\/$/, '')}/api`
    // 生产:同源,网关前缀下同源
    const { origin, pathname } = window.location
    const m = pathname.match(/^(.*\/app\/[a-z0-9_-]+)/i)
    const prefix = m ? m[1] : ''
    return `${origin}${prefix}/api`
  })

  return {
    settings,
    loading,
    error,
    scan,
    token,
    pingResult,
    load,
    save,
    addStatus,
    updateStatusMeta,
    removeStatus,
    statusLabel,
    statusColor,
    statusOptions,
    refreshScan,
    startScan,
    loadToken,
    rotateToken,
    revokeToken,
    testPing,
    apiBase,
  }
})
