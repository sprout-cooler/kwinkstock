<script setup lang="ts">
import { computed, ref } from 'vue'
import { useUiStore } from '@/stores/ui'
import { useAssetStore } from '@/stores/assets'
import { useSettingsStore } from '@/stores/settings'

const ui = useUiStore()
const assets = useAssetStore()
const settings = useSettingsStore()

const busy = ref(false)

async function scan(full = false) {
  busy.value = true
  try {
    await settings.startScan(full)
    assets.fetchList(true)
  } catch {
    /* toast handled */
  } finally {
    busy.value = false
  }
}

const offline = computed(() => ui.backendDown)
const libError = computed(() => assets.error)
const isTrash = computed(() => assets.filter.trash === true)
const libNotReady = computed(() => ui.health ? !ui.health.libraryReady : false)

const msg = computed(() => {
  if (offline.value) return '无法连接后端服务'
  if (libError.value) return '加载失败'
  if (isTrash.value) return '回收站是空的'
  if (libNotReady.value) return '素材库目录未就绪'
  if (assets.filterActive) return '当前筛选条件下没有素材'
  return '这里还没有素材'
})

const desc = computed(() => {
  if (offline.value) return '请确认 kwinkstock 服务已启动(默认 http://127.0.0.1:8787),然后点「重新连接」。'
  if (libError.value) return libError.value
  if (isTrash.value) return '被删除的素材会先进入这里,可随时还原。'
  if (libNotReady.value) return `库根目录 ${ui.health?.libraryRoot} 尚不可用,请把素材放进 data-share 共享目录后扫描。`
  if (assets.filterActive) return '试试放宽筛选条件,或清除全部筛选。'
  return '把视频、图片、音频等素材拖进 data-share 共享目录,然后一键扫描入库。'
})
</script>

<template>
  <div class="empty">
    <div class="icon">◆</div>
    <h2>{{ msg }}</h2>
    <p>{{ desc }}</p>

    <div class="acts">
      <template v-if="offline || libError">
        <button class="btn primary" @click="ui.refreshHealth().then(() => assets.reload())">重新连接</button>
      </template>
      <template v-else>
        <button class="btn primary" :disabled="busy" @click="scan(false)">{{ busy ? '扫描中…' : '立即扫描(增量)' }}</button>
        <button class="btn" :disabled="busy" @click="scan(true)">全量扫描</button>
        <button class="btn ghost" @click="assets.reset()">清除筛选</button>
      </template>
    </div>

    <p v-if="!offline && ui.health" class="mono path">库根:{{ ui.health.libraryRoot }}</p>
    <p v-if="!offline && ui.health && !ui.health.fts5" class="warn">提示:FTS5 未启用,全文搜索可能不可用。</p>
  </div>
</template>

<style scoped>
.empty {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 9px;
  text-align: center;
  padding: 32px;
  color: var(--fg-2);
}
.icon {
  font-size: 34px;
  color: var(--accent);
  opacity: 0.5;
}
h2 {
  margin: 0;
  font-size: var(--fs-lg);
  color: var(--fg-0);
  font-weight: 600;
}
p {
  margin: 0;
  max-width: 470px;
  line-height: 1.7;
  font-size: var(--fs-md);
}
.acts {
  display: flex;
  gap: 8px;
  margin-top: 8px;
  flex-wrap: wrap;
  justify-content: center;
}
.path {
  font-size: var(--fs-xs);
  color: var(--fg-3);
  margin-top: 8px;
}
.warn {
  font-size: var(--fs-sm);
  color: #fcd34d;
}
</style>
