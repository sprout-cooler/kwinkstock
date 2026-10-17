import { defineStore } from 'pinia'
import { ref } from 'vue'
import { tagApi } from '@/api'
import { toast } from './toast'
import type { Tag } from '@/api/types'

const PALETTE = ['#4f8cff', '#22c55e', '#f59e0b', '#ef4444', '#a855f7', '#06b6d4', '#ec4899', '#84cc16']

export const useTagStore = defineStore('tags', () => {
  const items = ref<Tag[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)

  async function load() {
    loading.value = true
    error.value = null
    try {
      const r = await tagApi.list()
      items.value = r.items || []
    } catch (e: any) {
      error.value = e?.message || '标签加载失败'
      items.value = []
    } finally {
      loading.value = false
    }
  }

  async function create(name: string, color: string) {
    await tagApi.create(name.trim(), color || PALETTE[0])
    await load()
    toast.success(`标签「${name.trim()}」已创建`)
  }

  async function patch(id: string, body: { name?: string; color?: string }) {
    await tagApi.patch(id, body)
    await load()
  }

  async function remove(id: string) {
    await tagApi.remove(id)
    await load()
    toast.success('标签已删除(素材本身保留)')
  }

  function byId(id: string) {
    return items.value.find((t) => t.id === id) || null
  }

  return { items, loading, error, load, create, patch, remove, byId, palette: PALETTE }
})
