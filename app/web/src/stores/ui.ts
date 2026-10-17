import { defineStore } from 'pinia'
import { ref, computed, watch } from 'vue'
import { healthApi } from '@/api'
import { toast } from './toast'
import type { HealthInfo } from '@/api/types'

export type MainView = 'library' | 'tags' | 'settings'

export const useUiStore = defineStore('ui', () => {
  const health = ref<HealthInfo | null>(null)
  const backendDown = ref(false)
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

  async function refreshHealth() {
    try {
      health.value = await healthApi.get()
      backendDown.value = false
    } catch (e) {
      backendDown.value = true
    }
  }

  async function boot() {
    booting.value = true
    await refreshHealth()
    if (backendDown) {
      toast.error('后端未启动或无法访问,界面数据不可用')
    } else if (health.value && !health.value.libraryReady) {
      toast.info('素材库目录未就绪,请把素材放入 data-share 后点击「立即扫描」')
    }
    booting.value = false
  }

  function openLightbox(id: string) {
    lightboxId.value = id
  }

  return {
    health,
    backendDown,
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
