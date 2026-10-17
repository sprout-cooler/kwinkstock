<script setup lang="ts">
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import { assetUrl, streamUrl } from '@/api/client'
import { useUiStore } from '@/stores/ui'
import { useAssetStore } from '@/stores/assets'
import { titleOf, formatBytes, formatDuration } from '@/utils/format'

const ui = useUiStore()
const assets = useAssetStore()

const zoom = ref(1)
const showInfo = ref(false)
const box = ref<HTMLElement | null>(null)

const asset = computed(() => assets.items.find((a) => a.id === ui.lightboxId) || null)
const index = computed(() => (asset.value ? assets.items.findIndex((a) => a.id === asset.value!.id) : -1))

const isImage = computed(() => asset.value?.kind === 'image' || asset.value?.kind === 'psd')
const isVideo = computed(() => asset.value?.kind === 'video')
const isAudio = computed(() => asset.value?.kind === 'audio')

const imgSrc = computed(() =>
  asset.value ? assetUrl(`/api/assets/${asset.value.id}/thumb`, { v: 1280, r: asset.value.updatedAt }) : '',
)

function prev() {
  if (index.value > 0) ui.lightboxId = assets.items[index.value - 1].id
}
function next() {
  if (index.value >= 0 && index.value < assets.items.length - 1) ui.lightboxId = assets.items[index.value + 1].id
}

function close() {
  ui.lightboxId = null
  zoom.value = 1
}

function onKey(e: KeyboardEvent) {
  if (!ui.lightboxId) return
  switch (e.key) {
    case 'Escape':
      close()
      break
    case 'ArrowLeft':
      prev()
      break
    case 'ArrowRight':
      next()
      break
    case 'ArrowUp':
      zoom.value = Math.min(5, zoom.value + 0.25)
      break
    case 'ArrowDown':
      zoom.value = Math.max(0.25, zoom.value - 0.25)
      break
    case '0':
      zoom.value = 1
      break
    case 'i':
      showInfo.value = !showInfo.value
      break
  }
}

function onWheel(e: WheelEvent) {
  e.preventDefault()
  zoom.value = Math.min(5, Math.max(0.25, zoom.value + (e.deltaY > 0 ? -0.2 : 0.2)))
}

onMounted(() => {
  window.addEventListener('keydown', onKey)
  document.addEventListener('wheel', onWheel, { passive: false })
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKey)
  document.removeEventListener('wheel', onWheel)
})

watch(
  () => ui.lightboxId,
  () => (zoom.value = 1),
)

// 灯箱内支持拖动平移
const dragging = ref(false)
const dx = ref(0)
const dy = ref(0)
function onDown(e: MouseEvent) {
  if (zoom.value <= 1) return
  dragging.value = true
  const sx = e.clientX - dx.value
  const sy = e.clientY - dy.value
  const move = (ev: MouseEvent) => {
    dx.value = ev.clientX - sx
    dy.value = ev.clientY - sy
  }
  const up = () => {
    dragging.value = false
    window.removeEventListener('mousemove', move)
    window.removeEventListener('mouseup', up)
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', up)
}
</script>

<template>
  <div v-if="asset" class="lb" ref="box" @click.self="close">
    <div class="bar">
      <span class="nm" :title="titleOf(asset)">{{ titleOf(asset) }}</span>
      <span class="hint">{{ index + 1 }} / {{ assets.items.length }}</span>
      <div class="spacer" />
      <button class="btn ghost sm" title="缩小 (−)" @click.stop="zoom = Math.max(0.25, zoom - 0.25)">−</button>
      <span class="hint z">{{ Math.round(zoom * 100) }}%</span>
      <button class="btn ghost sm" title="放大 (+)" @click.stop="zoom = Math.min(5, zoom + 0.25)">＋</button>
      <button class="btn ghost sm" title="原始大小 (0)" @click.stop="zoom = 1">1:1</button>
      <button class="btn ghost sm" :class="{ active: showInfo }" title="信息 (I)" @click.stop="showInfo = !showInfo">i</button>
      <button class="btn ghost sm" title="关闭 (ESC)" @click.stop="close">✕</button>
    </div>

    <button class="nav prev" :disabled="index <= 0" title="上一张 (←)" @click.stop="prev">‹</button>

    <div class="stage">
      <img
        v-if="isImage"
        :src="imgSrc"
        :alt="asset.name"
        :style="{ transform: `scale(${zoom}) translate(${dx}px, ${dy}px)`, cursor: dragging ? 'grabbing' : zoom > 1 ? 'grab' : 'default' }"
        @mousedown="onDown"
        draggable="false"
      />
      <video
        v-else-if="isVideo"
        :key="asset.id"
        :src="streamUrl(asset.id, true)"
        :poster="imgSrc"
        controls
        autoplay
        class="player"
      />
      <div v-else-if="isAudio" class="audio-wrap">
        <span class="big">🎵</span>
        <p>{{ asset.name }}</p>
        <audio :src="streamUrl(asset.id, true)" controls autoplay class="player" />
      </div>
      <div v-else class="noview">
        <span class="big">{{ asset.ext || '文件' }}</span>
        <p class="hint">该类型不支持灯箱预览</p>
      </div>
    </div>

    <button class="nav next" :disabled="index >= assets.items.length - 1" title="下一张 (→)" @click.stop="next">›</button>

    <div v-if="showInfo && asset" class="info card">
      <dl class="kv">
        <dt>类型</dt><dd>{{ asset.kind }}</dd>
        <dt>尺寸</dt><dd>{{ asset.width ? `${asset.width} × ${asset.height}` : '—' }}</dd>
        <dt v-if="asset.durationMs">时长</dt><dd v-if="asset.durationMs">{{ formatDuration(asset.durationMs) }}</dd>
        <dt>大小</dt><dd>{{ formatBytes(asset.size) }}</dd>
        <dt>路径</dt><dd class="mono">{{ asset.path }}</dd>
        <dt>评分</dt><dd>{{ asset.rating }} / 5</dd>
        <dt>标签</dt><dd>{{ asset.tags.map((t) => t.name).join('、') || '—' }}</dd>
        <dt v-if="asset.exif?.camera">相机</dt><dd v-if="asset.exif?.camera">{{ asset.exif.camera }}</dd>
        <dt v-if="asset.exif?.iso">ISO</dt><dd v-if="asset.exif?.iso">{{ asset.exif.iso }}</dd>
      </dl>
    </div>

    <div class="hint keys">← → 切换 · ↑ ↓ / 滚轮 缩放 · ESC 关闭 · 拖动平移</div>
  </div>
</template>

<style scoped>
.lb {
  position: fixed;
  inset: 0;
  z-index: 300;
  background: rgba(6, 7, 9, 0.96);
  display: flex;
  align-items: center;
  justify-content: center;
}
.bar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 40px;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 12px;
  background: linear-gradient(rgba(0, 0, 0, 0.7), transparent);
  z-index: 3;
}
.nm {
  font-size: var(--fs-md);
  max-width: 46vw;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.z {
  min-width: 38px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}
.stage {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  padding: 44px 62px 34px;
}
.stage img {
  max-width: 100%;
  max-height: 100%;
  object-fit: contain;
  user-select: none;
  transition: transform 0.08s linear;
}
.player {
  max-width: 100%;
  max-height: 100%;
  outline: none;
}
.audio-wrap {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}
.audio-wrap .big {
  font-size: 64px;
}
.audio-wrap p {
  margin: 0;
}
.audio-wrap .player {
  width: 460px;
  max-width: 80vw;
}
.noview {
  text-align: center;
}
.noview .big {
  font-size: var(--fs-lg);
  color: var(--fg-1);
  display: block;
  margin-bottom: 6px;
}
.nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 44px;
  height: 66px;
  background: rgba(255, 255, 255, 0.06);
  border: none;
  color: #fff;
  font-size: 26px;
  cursor: pointer;
  z-index: 3;
  border-radius: 6px;
}
.nav:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.14);
}
.nav:disabled {
  opacity: 0.2;
  cursor: default;
}
.prev {
  left: 8px;
}
.next {
  right: 8px;
}
.info {
  position: absolute;
  right: 12px;
  bottom: 40px;
  width: 260px;
  padding: 10px;
  background: rgba(20, 23, 28, 0.95);
  z-index: 4;
}
.keys {
  position: absolute;
  bottom: 12px;
  left: 0;
  right: 0;
  text-align: center;
  color: var(--fg-3);
  z-index: 3;
}
</style>
