import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { healthApi } from '@/api'
import { ApiError } from '@/api/client'
import { toast } from './toast'
import type { HealthInfo } from '@/api/types'

export type MainView = 'library' | 'tags' | 'settings'

export const useUiStore = defineStore('ui', () => {
  const health = ref<HealthInfo | null>(null)
  const backendDown = ref(false)
  /** 后端有响应但内容异常时的具体原因（backendDown 为 false 时才有值） */
  const healthError = ref<string | null>(null)
  const sidebarCollapsed = ref(localStorage.getItem('km.sidebar') === '1')
  const density = ref<number>(Number(localStorage.getItem('km.density') || 240) || 240)
  const viewMode = ref<'grid' | 'list'>(localStorage.getItem('km.viewMode') === 'list' ? 'list' : 'grid')
  const narrow = ref(window.innerWidth < 1100)
  const lightboxId = ref<string | null>(null)
  const filterOpen = ref(false)
  const taskDrawerOpen = ref(false)
  const booting = ref(true)
  const view = ref<MainView>('library')
  /** 侧栏高亮:library 时用 kind/trash/smart 区分 */
  const librarySection = ref<'all' | 'kind' | 'smart' | 'trash'>('all')

  watch(sidebarCollapsed, (v) => localStorage.setItem('km.sidebar', v ? '1' : '0'))
  watch(density, (v) => localStorage.setItem('km.density', String(v)))
  watch(viewMode, (v) => localStorage.setItem('km.viewMode', v))

  const onResize = () => {
    narrow.value = window.innerWidth < 1100
    if (window.innerWidth < 760) sidebarCollapsed.value = true
  }
  window.addEventListener('resize', onResize)

  /**
   * 探测后端连通性。
   *
   * ⚠️ 别把「响应异常」也当成「后端离线」—— 那会把「304 空 body」「HTML 被当 JSON」
   *    这类前端侧问题报成「后端未启动」，排查方向完全跑偏。
   *    只有 fetch 本身抛错（DNS/连接被拒/CORS 拦截）才是真的连不上。
   */
  async function refreshHealth() {
    try {
      health.value = await healthApi.get()
      backendDown.value = false
      healthError.value = null
    } catch (e) {
      const err = e as ApiError
      // NETWORK = fetch 直接抛错：请求根本没送达后端
      backendDown.value = err.code === 'NETWORK'
      healthError.value = err.code === 'NETWORK' ? null : describeError(err)
    }
  }

  /** 把错误码翻译成人能看懂的原因，便于用户自助判断 */
  function describeError(e: ApiError): string {
    switch (e.code) {
      case 'BAD_RESPONSE':
        return '后端有响应但内容异常（通常是浏览器缓存了旧版本页面，尝试强制刷新 Ctrl+F5）'
      case 'BAD_ENVELOPE':
        return '后端响应格式与契约不符（可能版本不匹配）'
      case 'HTTP_404':
        return '接口不存在（网关前缀或版本不匹配）'
      case 'HTTP_502':
      case 'HTTP_503':
        return '网关无法连接后端（应用可能正在启动）'
      default:
        return `后端返回异常（${e.code}${e.status ? ' / HTTP ' + e.status : ''}）`
    }
  }

  async function boot() {
    booting.value = true
    await refreshHealth()
    if (backendDown) {
      toast.error('后端未启动或无法访问，请确认应用已启动')
    } else if (healthError.value) {
      toast.error(healthError.value)
    } else if (health.value && !health.value.libraryReady) {
      toast.info('素材库目录未就绪，请把素材放入 data-share 后点击「立即扫描」')
    }
    booting.value = false
  }

  function openLightbox(id: string) {
    lightboxId.value = id
  }

  return {
    health,
    backendDown,
    healthError,
    sidebarCollapsed,
    density,
    viewMode,
    narrow,
    lightboxId,
    filterOpen,
    taskDrawerOpen,
    booting,
    view,
    librarySection,
    refreshHealth,
    boot,
    openLightbox,
    libraryReady: computed(() => health.value?.libraryReady === true),
  }
})
