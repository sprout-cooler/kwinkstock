import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { taskApi } from '@/api'
import { toast } from './toast'
import type { TaskItem, TaskStats } from '@/api/types'

export const useTaskStore = defineStore('tasks', () => {
  const items = ref<TaskItem[]>([])
  const stats = ref<TaskStats>({})
  const loading = ref(false)
  const error = ref<string | null>(null)
  const lastLoadedAt = ref<string | null>(null)

  let timer: number | null = null

  const hasRunning = computed(() => items.value.some((t) => t.state === 'running' || t.state === 'pending'))

  async function load() {
    loading.value = items.value.length === 0
    error.value = null
    try {
      const r = await taskApi.list()
      items.value = r.items || []
      stats.value = r.stats || {}
      lastLoadedAt.value = new Date().toISOString()
      // 有运行中任务才继续轮询
      schedule()
    } catch (e: any) {
      error.value = e?.message || '任务加载失败'
      schedule()
    } finally {
      loading.value = false
    }
  }

  function schedule() {
    stop()
    if (!hasRunning.value) return
    timer = window.setTimeout(() => load(), 2000)
  }

  function start() {
    load()
  }

  function stop() {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  async function retry(id: string) {
    await taskApi.retry(id)
    toast.success('任务已重新入队')
    await load()
  }

  async function clearFinished() {
    await taskApi.clear()
    await load()
  }

  return {
    items,
    stats,
    loading,
    error,
    lastLoadedAt,
    hasRunning,
    load,
    start,
    stop,
    retry,
    clearFinished,
    runningCount: computed(() => items.value.filter((t) => t.state === 'running').length),
    failedCount: computed(() => items.value.filter((t) => t.state === 'failed').length),
  }
})
