<script setup lang="ts">
import { onMounted, onBeforeUnmount, watch } from 'vue'
import { useUiStore } from '@/stores/ui'
import { useAssetStore } from '@/stores/assets'
import { useTagStore } from '@/stores/tags'
import { useSmartStore } from '@/stores/smartfolders'
import { useTaskStore } from '@/stores/tasks'
import AppSidebar from '@/components/AppSidebar.vue'
import AppToolbar from '@/components/AppToolbar.vue'
import AssetGrid from '@/components/AssetGrid.vue'
import DetailPanel from '@/components/DetailPanel.vue'
import BatchBar from '@/components/BatchBar.vue'
import Lightbox from '@/components/Lightbox.vue'
import TaskDrawer from '@/components/TaskDrawer.vue'
import TagsPage from '@/components/TagsPage.vue'
import SettingsPage from '@/components/SettingsPage.vue'
import ToastHost from '@/components/ToastHost.vue'

const ui = useUiStore()
const assets = useAssetStore()
const tags = useTagStore()
const smart = useSmartStore()
const tasks = useTaskStore()

// 定期探活,后端恢复后自动解除离线态
let healthTimer: number | null = null

onMounted(async () => {
  await ui.boot()
  await Promise.all([assets.fetchList(true), tags.load(), smart.load()])
  tasks.start()
  healthTimer = window.setInterval(() => ui.refreshHealth(), 15000)
})

onBeforeUnmount(() => {
  if (healthTimer !== null) clearInterval(healthTimer)
})

// 窄屏时详情面板与网格争空间,自动收起侧栏
watch(
  () => ui.narrow,
  (narrow) => {
    if (narrow) assets.activeId = null
  },
)
</script>

<template>
  <div class="root">
    <AppSidebar />

    <main class="main">
      <AppToolbar />

      <div class="content">
        <template v-if="ui.view === 'library'">
          <div class="work">
            <AssetGrid />
            <DetailPanel />
          </div>
          <BatchBar />
        </template>
        <TagsPage v-else-if="ui.view === 'tags'" />
        <SettingsPage v-else-if="ui.view === 'settings'" />
      </div>
    </main>

    <Lightbox v-if="ui.lightboxId" />
    <TaskDrawer v-if="ui.taskDrawerOpen" />
    <ToastHost />

    <!-- 后端异常横幅：区分「连不上」与「有响应但内容异常」，避免误导排查方向 -->
    <div v-if="ui.backendDown || ui.healthError" class="offline">
      <span v-if="ui.backendDown">⚠ 无法连接后端服务 — 请确认 KwinkStock 已启动</span>
      <span v-else>⚠ {{ ui.healthError }}</span>
      <button class="btn sm" @click="ui.refreshHealth().then(() => assets.reload())">重试</button>
    </div>
  </div>
</template>

<style scoped>
.root {
  display: flex;
  height: 100%;
  overflow: hidden;
}
.main {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-width: 0;
}
.content {
  flex: 1;
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.work {
  flex: 1;
  display: flex;
  min-height: 0;
}
.offline {
  position: fixed;
  top: 10px;
  left: 50%;
  transform: translateX(-50%);
  z-index: 400;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 7px 12px;
  background: rgba(239, 68, 68, 0.14);
  border: 1px solid rgba(239, 68, 68, 0.45);
  border-radius: var(--radius);
  color: #fecaca;
  font-size: var(--fs-md);
  backdrop-filter: blur(6px);
}
</style>
