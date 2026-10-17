<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useAssetStore } from '@/stores/assets'
import { useTagStore } from '@/stores/tags'
import { useSettingsStore } from '@/stores/settings'
import RatingStars from './RatingStars.vue'
import ConfirmModal from './ConfirmModal.vue'

const assets = useAssetStore()
const tags = useTagStore()
const settings = useSettingsStore()

const tagOpen = ref(false)
const statusOpen = ref(false)
const busy = ref(false)
const confirmDel = ref(false)

const ids = computed(() => Array.from(assets.selected))
const count = computed(() => ids.value.length)
const inTrash = computed(() => assets.filter.trash === true)

onMounted(() => {
  tags.load()
  if (!settings.settings) settings.load()
})

async function run(fn: () => Promise<void>) {
  busy.value = true
  try {
    await fn()
  } catch {
    /* toast handled */
  } finally {
    busy.value = false
    tagOpen.value = false
    statusOpen.value = false
  }
}

async function addTag(id: string) {
  if (!count.value) return
  await run(() => assets.batchTag(ids.value, [id]))
}

async function removeTag(id: string) {
  await run(() => assets.batchTag(ids.value, [id], true))
}

async function setRating(v: number) {
  if (!count.value) return
  await run(() => assets.batchRating(ids.value, v))
}

async function setStatus(v: string) {
  await run(() => assets.batchStatus(ids.value, v))
}

async function doDelete() {
  confirmDel.value = false
  await run(() => assets.batchDelete(ids.value))
}

async function doRestore() {
  await run(() => assets.batchRestore(ids.value))
}

async function doPurge() {
  confirmDel.value = false
  await run(() => assets.purgeRecords(ids.value))
}

function hasTag(id: string) {
  // 批量:所有选中素材都已有该标签时,视为可移除
  const sel = assets.items.filter((a) => assets.isSelected(a.id))
  return sel.length > 0 && sel.every((a) => a.tags.some((t) => t.id === id))
}
</script>

<template>
  <div v-if="assets.selectionMode" class="batchbar">
    <div class="left">
      <button class="btn sm ghost" @click="assets.exitSelection()">退出</button>
      <button class="btn sm" @click="assets.selectAllVisible()">全选本页</button>
      <button class="btn sm" :disabled="!assets.selectedCount" @click="assets.clearSelection()">清空选择</button>
      <span class="cnt">已选 <b>{{ count }}</b> 项</span>
    </div>

    <div class="right">
      <!-- 批量标签 -->
      <div class="menu-wrap">
        <button class="btn sm" :disabled="!count || busy" @click="tagOpen = !tagOpen; statusOpen = false">🏷 标签 ▾</button>
        <div v-if="tagOpen" class="popover tagmenu">
          <p class="section-title">添加标签</p>
          <button v-for="t in tags.items" :key="t.id" class="chip pick" @click="addTag(t.id)">
            <i class="dot" :style="{ background: t.color }" />{{ t.name }}
          </button>
          <span v-if="!tags.items.length" class="hint">暂无标签</span>
          <hr class="sep" />
          <p class="section-title">移除标签</p>
          <button
            v-for="t in tags.items.filter((x) => hasTag(x.id))"
            :key="'r' + t.id"
            class="chip pick off"
            @click="removeTag(t.id)"
          >
            <i class="dot" :style="{ background: t.color }" />{{ t.name }} ✕
          </button>
        </div>
      </div>

      <!-- 批量评分 -->
      <RatingStars :model-value="0" size="sm" @change="setRating" />

      <!-- 批量状态 -->
      <div class="menu-wrap">
        <button class="btn sm" :disabled="!count || busy" @click="statusOpen = !statusOpen; tagOpen = false">状态 ▾</button>
        <div v-if="statusOpen" class="popover tagmenu">
          <button v-for="s in settings.statusOptions" :key="s.key" class="chip pick" @click="setStatus(s.key)">
            <i class="dot" :style="{ background: s.color }" />{{ s.label }}
          </button>
        </div>
      </div>

      <button v-if="!inTrash" class="btn sm danger" :disabled="!count || busy" @click="confirmDel = true">删除</button>
      <template v-else>
        <button class="btn sm" :disabled="!count || busy" @click="doRestore">还原</button>
        <button class="btn sm danger" :disabled="!count || busy" @click="confirmDel = true">从库中移除</button>
      </template>
    </div>

    <ConfirmModal
      v-if="confirmDel"
      :title="inTrash ? '从库中彻底移除' : '移入回收站'"
      :message="
        inTrash
          ? `将从库中移除 ${count} 条素材记录,不可撤销。\n\n注意:只删除库记录,磁盘上的素材文件不会被删除。`
          : `将把 ${count} 个素材移入回收站,可随时还原,不会影响磁盘文件。`
      "
      @close="confirmDel = false"
    >
      <template #footer>
        <button class="btn" @click="confirmDel = false">取消</button>
        <button v-if="inTrash" class="btn danger" @click="doPurge">移除记录</button>
        <button v-else class="btn danger" @click="doDelete">移入回收站</button>
      </template>
    </ConfirmModal>
  </div>
</template>

<style scoped>
.batchbar {
  flex: none;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 6px 12px;
  background: var(--bg-2);
  border-top: 1px solid var(--accent-dim);
  flex-wrap: wrap;
}
.left,
.right {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.right {
  margin-left: auto;
}
.cnt {
  font-size: var(--fs-sm);
  color: var(--fg-1);
}
.cnt b {
  color: var(--accent);
}
.menu-wrap {
  position: relative;
}
.tagmenu {
  bottom: calc(100% + 6px);
  left: 0;
  min-width: 190px;
  max-height: 280px;
  overflow-y: auto;
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-content: flex-start;
}
.chip.pick {
  cursor: pointer;
}
.chip.pick:hover {
  background: var(--bg-hover);
  color: var(--fg-0);
}
.chip.pick.off:hover {
  background: rgba(239, 68, 68, 0.16);
  color: #fecaca;
}
.sep {
  width: 100%;
  border: none;
  border-top: 1px solid var(--line);
  margin: 5px 0;
}
</style>
