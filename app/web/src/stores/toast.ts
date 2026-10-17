import { ref } from 'vue'

export interface ToastItem {
  id: number
  kind: 'info' | 'success' | 'error'
  text: string
}

let seq = 0
const items = ref<ToastItem[]>([])

function push(kind: ToastItem['kind'], text: string, ttl = 4000) {
  const id = ++seq
  items.value = [...items.value, { id, kind, text }]
  setTimeout(() => {
    items.value = items.value.filter((t) => t.id !== id)
  }, ttl)
  return id
}

export const toast = {
  items,
  info: (t: string) => push('info', t),
  success: (t: string) => push('success', t),
  error: (t: string) => push('error', t, 6000),
  dismiss: (id: number) => {
    items.value = items.value.filter((t) => t.id !== id)
  },
}
