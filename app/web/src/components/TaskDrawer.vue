<script setup lang="ts">
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useTaskStore } from '@/stores/tasks'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { formatDate } from '@/utils/format'

const tasks = useTaskStore()
const settings = useSettingsStore()
const ui = useUiStore()

const scanning = ref(false)
let scanTimer: number | null = null

onMounted(() => {
  tasks.start()
  settings.refreshScan()
  scanTimer = window.setInterval(() => settings.refreshScan(), 2000)
})
onBeforeUnmount(() => {
  tasks.stop()
  if (scanTimer !== null) clearInterval(scanTimer)
})

const scan = computed(() => settings.scan)

async function startScan(full: boolean) {
  scanning.value = true
  try {
    await settings.startScan(full)
    tasks.start()
  } catch {
    /* handled */
  } finally {
    scanning.value = false
  }
}

const STATE_LABEL: Record<string, string> = {
  pending: '排队中',
  running: '运行中',
  done: '完成',
  failed: '失败',
}
const STATE_COLOR: Record<string, string> = {
  pending: '#7d8792',
  running: '#4f8cff',
  done: '#22c55e',
  failed: '#ef4444',
}
const TYPE_LABEL: Record<string, string> = {
  scan: '扫描',
  thumb: '缩略图',
  transcode: '转码',
  upload: '上传',
}
const TYPE_ICON: Record<string, string> = {
  scan: '🔍',
  thumb: '🖼',
  transcode: '🎞',
  upload: '⬆',
}

function close() {
  ui.taskDrawerOpen = false
}
</script>

<template>
  <div class="mask" @click.self="close">
    <aside class="drawer">
      <header>
        <span class="ttl">任务中心</span>
        <div class="spacer" />
        <button class="btn ghost sm" :disabled="!tasks.items.length" @click="tasks.clearFinished()">清理已结束</button>
        <button class="btn ghost sm" @click="close">✕</button>
      </header>

      <!-- 扫描状态 -->
      <section class="scanbox">
        <div class="row">
          <span class="sdot" :class="{ run: scan?.running }" />
          <b>{{ scan?.running ? '扫描进行中' : '扫描空闲' }}</b>
          <div class="spacer" />
          <button class="btn sm" :disabled="scanning || scan?.running" @click="startScan(false)">增量扫描</button>
          <button class="btn sm primary" :disabled="scanning || scan?.running" @click="startScan(true)">全量扫描</button>
        </div>
        <div v-if="scan" class="stats">
          <span>已扫 <b>{{ scan.scanned }}</b></span>
          <span>新增 <b class="ok">{{ scan.added }}</b></span>
          <span>跳过 <b>{{ scan.skipped }}</b></span>
          <span>失败 <b :class="{ err: scan.failed > 0 }">{{ scan.failed }}</b></span>
        </div>
        <p v-if="scan?.currentPath" class="mono cur">当前:{{ scan.currentPath }}</p>
        <p v-if="scan?.startedAt" class="hint">
          开始 {{ formatDate(scan.startedAt) }}
          <template v-if="scan.finishedAt"> · 结束 {{ formatDate(scan.finishedAt) }}</template>
        </p>
      </section>

      <div class="tabs">
        <span class="cnt" v-if="tasks.runningCount">{{ tasks.runningCount }} 运行中</span>
        <span class="cnt err" v-if="tasks.failedCount">{{ tasks.failedCount }} 失败</span>
        <span class="cnt" v-if="!tasks.runningCount && !tasks.failedCount">共 {{ tasks.items.length }} 个任务</span>
      </div>

      <div class="list scroll-y">
        <p v-if="tasks.loading" class="hint pad">加载中…</p>
        <p v-else-if="!tasks.items.length" class="hint pad">暂无任务记录</p>

        <div v-for="t in tasks.items" :key="t.id" class="task">
          <div class="trow">
            <span class="ico">{{ TYPE_ICON[t.type] || '•' }}</span>
            <span class="ttype">{{ TYPE_LABEL[t.type] || t.type }}</span>
            <span class="tstate" :style="{ color: STATE_COLOR[t.state] }">{{ STATE_LABEL[t.state] || t.state }}</span>
            <div class="spacer" />
            <button v-if="t.state === 'failed'" class="btn ghost sm" @click="tasks.retry(t.id)">重试</button>
          </div>
          <div class="ttitle">{{ t.title || t.type }}</div>
          <div v-if="t.detail" class="tdetail">{{ t.detail }}</div>
          <div class="bar-track">
            <div class="bar-fill" :class="t.state" :style="{ width: Math.max(2, t.progress || 0) + '%' }" />
          </div>
          <div class="tfoot">
            <span class="hint">{{ t.progress || 0 }}%</span>
            <span class="hint">{{ formatDate(t.updatedAt) }}</span>
          </div>
          <p v-if="t.error" class="err">✕ {{ t.error }}</p>
        </div>
      </div>
    </aside>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.4);
  z-index: 150;
}
.drawer {
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  width: 400px;
  max-width: 92vw;
  background: var(--bg-1);
  border-left: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  box-shadow: var(--shadow);
}
header {
  height: 44px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 12px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.ttl {
  font-weight: 600;
}
.scanbox {
  padding: 11px 12px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.sdot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--fg-3);
  flex: none;
}
.sdot.run {
  background: var(--accent);
  box-shadow: 0 0 0 3px rgba(79, 140, 255, 0.2);
  animation: pulse 1.2s ease-in-out infinite;
}
@keyframes pulse {
  50% {
    opacity: 0.45;
  }
}
.stats {
  display: flex;
  gap: 14px;
  margin-top: 8px;
  font-size: var(--fs-sm);
  color: var(--fg-2);
}
.stats b {
  color: var(--fg-0);
}
.stats .ok {
  color: var(--ok);
}
.stats .err {
  color: var(--err);
}
.cur {
  font-size: var(--fs-xs);
  color: var(--fg-3);
  margin: 6px 0 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.tabs {
  padding: 7px 12px;
  border-bottom: 1px solid var(--line);
  display: flex;
  gap: 10px;
  flex: none;
}
.cnt {
  font-size: var(--fs-sm);
  color: var(--fg-2);
}
.cnt.err {
  color: #fca5a5;
}
.list {
  flex: 1;
  padding: 8px 12px;
}
.task {
  background: var(--bg-2);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: 8px 9px;
  margin-bottom: 7px;
}
.trow {
  display: flex;
  align-items: center;
  gap: 6px;
}
.ico {
  font-size: 12px;
}
.ttype {
  font-size: var(--fs-sm);
  color: var(--fg-2);
}
.tstate {
  font-size: var(--fs-xs);
  font-weight: 600;
}
.ttitle {
  font-size: var(--fs-md);
  margin-top: 2px;
  color: var(--fg-0);
}
.tdetail {
  font-size: var(--fs-sm);
  color: var(--fg-2);
  margin-top: 1px;
  word-break: break-all;
}
.bar-track {
  height: 3px;
  background: var(--bg-3);
  border-radius: 2px;
  overflow: hidden;
  margin: 7px 0 3px;
}
.bar-fill {
  height: 100%;
  background: var(--accent);
  transition: width 0.3s;
}
.bar-fill.done {
  background: var(--ok);
}
.bar-fill.failed {
  background: var(--err);
}
.bar-fill.pending {
  background: var(--fg-3);
}
.tfoot {
  display: flex;
  justify-content: space-between;
}
.err {
  color: #fca5a5;
  font-size: var(--fs-sm);
  margin: 4px 0 0;
  word-break: break-all;
}
.pad {
  padding: 8px;
}
</style>
