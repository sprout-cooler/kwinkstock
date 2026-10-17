import { defineStore } from 'pinia'
import { ref, computed } from 'vue'
import { smartFolderApi } from '@/api'
import { toast } from './toast'
import type { SmartFolder, SmartQuery } from '@/api/types'

export const useSmartStore = defineStore('smartFolders', () => {
  const items = ref<SmartFolder[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function load() {
    loading.value = true
    error.value = null
    try {
      const r = await smartFolderApi.list()
      items.value = r.items || []
    } catch (e: any) {
      error.value = e?.message || '智能文件夹加载失败'
      items.value = []
    } finally {
      loading.value = false
    }
  }

  async function create(name: string, query: SmartQuery, icon?: string) {
    await smartFolderApi.create(name.trim(), query, icon)
    await load()
    toast.success(`智能文件夹「${name.trim()}」已创建`)
  }

  async function patch(id: string, body: { name?: string; query?: SmartQuery; icon?: string }) {
    await smartFolderApi.patch(id, body)
    await load()
  }

  async function remove(id: string) {
    await smartFolderApi.remove(id)
    await load()
    toast.success('智能文件夹已删除')
  }

  return {
    items,
    loading,
    error,
    load,
    create,
    patch,
    remove,
    totalCount: computed(() => items.value.reduce((s, f) => s + (f.count || 0), 0)),
  }
})
