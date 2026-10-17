<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, watch } from 'vue'
import type { Asset } from '@/api/types'
import { thumbUrl } from '@/api/client'
import { isPlayable } from '@/utils/format'

const props = withDefaults(defineProps<{ asset: Asset; version?: 320 | 1280 }>(), { version: 320 })

const root = ref<HTMLElement | null>(null)
const state = ref<'loading' | 'ready' | 'error'>('loading')
const src = ref('')
const visible = ref(false)

let retries = 0
let timer: number | null = null
let io: IntersectionObserver | null = null

function setSrc() {
  src.value = thumbUrl(props.asset.id, props.version, props.asset.updatedAt)
  state.value = 'loading'
}

function onLoad() {
  state.value = 'ready'
  retries = 0
}

function onError() {
  // thumbStatus==='pending' 或缩略图 404 → 每 1.5s 重试,最多 20 次
  if (retries >= 20) {
    state.value = 'error'
    return
  }
  retries += 1
  state.value = 'loading'
  timer = window.setTimeout(setSrc, 1500)
}

function clearTimer() {
  if (timer !== null) {
    clearTimeout(timer)
    timer = null
  }
}

onMounted(() => {
  if (!root.value || typeof IntersectionObserver === 'undefined') {
    visible.value = true
    setSrc()
    return
  }
  io = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) {
        visible.value = true
        setSrc()
        io?.disconnect()
      }
    },
    { rootMargin: '400px 0px' },
  )
  io.observe(root.value)
})

onBeforeUnmount(() => {
  clearTimer()
  io?.disconnect()
})

watch(
  () => [props.asset.id, props.asset.updatedAt, props.version],
  () => {
    retries = 0
    clearTimer()
    if (visible.value) setSrc()
  },
)
</script>

<template>
  <div ref="root" class="thumb" :class="`state-${state}`">
    <div v-if="state === 'loading'" class="ph skeleton" />
    <img
      v-if="src && state !== 'error'"
      :src="src"
      :alt="asset.name"
      decoding="async"
      @load="onLoad"
      @error="onError"
    />
    <div v-if="state === 'error'" class="ph err">
      <span>⚠</span>
      <small>缩略图不可用</small>
    </div>
    <span v-if="isPlayable(asset)" class="play-mark">▶</span>
  </div>
</template>

<style scoped>
.thumb {
  position: relative;
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  background: var(--bg-2);
}
.ph {
  position: absolute;
  inset: 0;
}
.ph.err {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  color: var(--fg-3);
  font-size: 18px;
  background: var(--bg-2);
}
.ph.err small {
  font-size: var(--fs-xs);
}
img {
  width: 100%;
  height: 100%;
  object-fit: cover;
  display: block;
}
.play-mark {
  position: absolute;
  top: 6px;
  right: 6px;
  width: 22px;
  height: 22px;
  border-radius: 50%;
  background: rgba(0, 0, 0, 0.55);
  color: #fff;
  font-size: 9px;
  display: flex;
  align-items: center;
  justify-content: center;
  padding-left: 2px;
  pointer-events: none;
}
</style>
