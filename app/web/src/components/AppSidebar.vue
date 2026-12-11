<script setup lang="ts">
import { computed, ref } from 'vue'
import { useAssetStore } from '@/stores/assets'
import { useTagStore } from '@/stores/tags'
import { useSmartStore } from '@/stores/smartfolders'
import { useUiStore } from '@/stores/ui'
import { useTaskStore } from '@/stores/tasks'
import { KIND_LABEL, KIND_ICON } from '@/utils/format'
import type { AssetKind } from '@/api/types'
import SmartFolderDialog from './SmartFolderDialog.vue'

const assets = useAssetStore()
const tags = useTagStore()
const smart = useSmartStore()
const ui = useUiStore()
const tasks = useTaskStore()

const KINDS: AssetKind[] = ['image', 'video', 'audio', 'doc', 'font']
const activeKind = ref<AssetKind | ''>('')
const smartDialog = ref(false)
const editingSmartId = ref<string | null>(null)

const collapsed = computed(() => ui.sidebarCollapsed)

function enterLibrary(section: 'all' | 'kind' | 'smart' | 'trash') {
  ui.view = 'library'
  ui.librarySection = section
  assets.exitSelection()
}

function goAll() {
  activeKind.value = ''
  enterLibrary('all')
  assets.applyQuery({})
  assets.fetchList(true)
}

function goKind(kind: AssetKind) {
  activeKind.value = kind
  enterLibrary('kind')
  assets.applyQuery({ kind })
  assets.fetchList(true)
}

function goTrash() {
  activeKind.value = ''
  enterLibrary('trash')
  assets.applyQuery({ trash: true })
  assets.fetchList(true)
}

function toggleTag(tagId: string) {
  const i = assets.filter.tags.indexOf(tagId)
  if (i >= 0) assets.filter.tags.splice(i, 1)
  else assets.filter.tags.push(tagId)
  assets.fetchList(true)
}

function excludeTag(tagId: string) {
  const i = assets.filter.excludeTags.indexOf(tagId)
  if (i >= 0) assets.filter.excludeTags.splice(i, 1)
  else assets.filter.excludeTags.push(tagId)
  assets.fetchList(true)
}

function openSmart(id: string) {
  const sf = smart.items.find((f) => f.id === id)
  if (!sf) return
  activeKind.value = ''
  enterLibrary('smart')
  assets.applyQuery(sf.query)
  assets.fetchList(true)
}

function editSmart(id: string | null) {
  editingSmartId.value = id
  smartDialog.value = true
}

function isActiveSmart(id: string) {
  if (ui.librarySection !== 'smart') return false
  const target = smart.items.find((f) => f.id === id)
  if (!target) return false
  return JSON.stringify(assets.currentSmartQuery()) === JSON.stringify(target.query || {})
}

function goTags() {
  ui.view = 'tags'
  tags.load()
}

function goSettings() {
  ui.view = 'settings'
}

function openTasks() {
  ui.taskDrawerOpen = true
  tasks.start()
}
</script>

<template>
  <aside class="sidebar" :class="{ collapsed }">
    <div class="brand">
      <span class="logo">◆</span>
      <span v-if="!collapsed" class="name">KwinkStock</span>
      <!-- 版本徽章挂载点：内容与样式由 fn-app-chrome.js 注入；
           折叠态必须一起隐藏，否则会顶掉侧栏布局 -->
      <span v-if="!collapsed" class="fn-ver-badge" data-fn-version></span>
      <button v-if="!collapsed" class="btn ghost sm collapse" title="折叠侧栏" @click="ui.sidebarCollapsed = true">⟨</button>
      <button v-else class="btn ghost sm expand" title="展开侧栏" @click="ui.sidebarCollapsed = false">⟩</button>
    </div>

    <nav class="scroll-y nav">
      <div class="group">
        <button class="nav-item" :class="{ on: ui.view === 'library' && ui.librarySection === 'all' }" :title="'全部素材'" @click="goAll">
          <i class="ico">▦</i><span v-if="!collapsed">全部素材</span>
        </button>
        <button
          v-for="k in KINDS"
          :key="k"
          class="nav-item"
          :class="{ on: ui.view === 'library' && ui.librarySection === 'kind' && activeKind === k }"
          :title="KIND_LABEL[k]"
          @click="goKind(k)"
        >
          <i class="ico">{{ KIND_ICON[k] }}</i><span v-if="!collapsed">{{ KIND_LABEL[k] }}</span>
        </button>
      </div>

      <div class="group">
        <div class="ghead">
          <span v-if="!collapsed">标签</span>
          <button v-if="!collapsed" class="btn ghost sm" title="标签管理" @click="goTags">管理</button>
        </div>
        <button
          v-for="t in tags.items.slice(0, collapsed ? 6 : 40)"
          :key="t.id"
          class="nav-item tag-item"
          :class="{ on: assets.filter.tags.includes(t.id), off: assets.filter.excludeTags.includes(t.id) }"
          :title="`${t.name} · ${t.count} 项(点击筛选,右键排除)`"
          @click="toggleTag(t.id)"
          @contextmenu.prevent="excludeTag(t.id)"
        >
          <i class="dot" :style="{ background: t.color }" />
          <span v-if="!collapsed" class="tname">{{ t.name }}</span>
          <template v-if="!collapsed">
            <em class="cnt">{{ t.count }}</em>
            <button class="ex" title="排除此标签(AND 反向)" @click.stop="excludeTag(t.id)">−</button>
          </template>
        </button>
        <p v-if="!collapsed && tags.items.length === 0" class="hint pad">暂无标签</p>
        <p v-else-if="!collapsed" class="hint pad tiny">点标签做 AND 筛选,点「−」或右键排除</p>
      </div>

      <div class="group">
        <div class="ghead">
          <span v-if="!collapsed">智能文件夹</span>
          <button v-if="!collapsed" class="btn ghost sm" title="新建智能文件夹" @click="editSmart(null)">＋</button>
        </div>
        <button
          v-for="f in smart.items"
          :key="f.id"
          class="nav-item"
          :class="{ on: isActiveSmart(f.id) }"
          :title="`${f.name} · ${f.count} 项`"
          @click="openSmart(f.id)"
        >
          <i class="ico">{{ f.icon || '⚡' }}</i>
          <span v-if="!collapsed" class="tname">{{ f.name }}</span>
          <template v-if="!collapsed">
            <em class="cnt">{{ f.count }}</em>
            <button class="ex" title="编辑" @click.stop="editSmart(f.id)">✎</button>
          </template>
        </button>
        <p v-if="!collapsed && smart.items.length === 0" class="hint pad">暂无智能文件夹</p>
      </div>

      <div class="group">
        <button class="nav-item" :class="{ on: ui.view === 'library' && ui.librarySection === 'trash' }" title="回收站" @click="goTrash">
          <i class="ico">🗑</i><span v-if="!collapsed">回收站</span>
        </button>
        <button class="nav-item" :class="{ on: ui.taskDrawerOpen }" title="任务中心" @click="openTasks">
          <i class="ico">⟳</i>
          <span v-if="!collapsed">任务中心</span>
          <em v-if="!collapsed && tasks.runningCount" class="cnt run">{{ tasks.runningCount }}</em>
          <em v-else-if="!collapsed && tasks.failedCount" class="cnt warn">{{ tasks.failedCount }}</em>
        </button>
        <button class="nav-item" title="标签管理" :class="{ on: ui.view === 'tags' }" @click="goTags">
          <i class="ico">#</i><span v-if="!collapsed">标签管理</span>
        </button>
        <button class="nav-item" title="设置" :class="{ on: ui.view === 'settings' }" @click="goSettings">
          <i class="ico">⚙</i><span v-if="!collapsed">设置</span>
        </button>
      </div>
    </nav>

    <div class="foot" v-if="!collapsed">
      <span class="ver" :class="{ down: ui.backendDown }">{{ ui.backendDown ? '● 后端离线' : 'v' + (ui.health?.version || '?') }}</span>
      <span class="hint" v-if="ui.health && !ui.backendDown">
        DB {{ ui.health.db }} · fts5 {{ ui.health.fts5 ? '✓' : '✗' }} · ffmpeg {{ ui.health.ffmpeg ? '✓' : '✗' }}
      </span>
    </div>
  </aside>

  <SmartFolderDialog v-if="smartDialog" :edit-id="editingSmartId" @close="smartDialog = false" />
</template>

<style scoped>
.sidebar {
  width: var(--sidebar-w);
  flex: none;
  background: var(--bg-1);
  border-right: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  transition: width 0.15s ease;
  overflow: hidden;
}
.sidebar.collapsed {
  width: var(--sidebar-w-collapsed);
}
.brand {
  height: var(--toolbar-h);
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 0 10px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.logo {
  color: var(--accent);
  font-size: 15px;
}
.name {
  font-weight: 600;
  letter-spacing: 0.02em;
}
.collapse,
.expand {
  margin-left: auto;
}
.expand {
  font-size: 10px;
  padding: 2px 5px;
}
.nav {
  flex: 1;
  padding: 8px 6px;
}
.group {
  margin-bottom: 14px;
}
.ghead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 2px 6px 4px;
  font-size: var(--fs-xs);
  color: var(--fg-3);
  text-transform: uppercase;
  letter-spacing: 0.06em;
  font-weight: 600;
}
.nav-item {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 5px 7px;
  margin-bottom: 1px;
  background: none;
  border: none;
  border-radius: var(--radius-sm);
  color: var(--fg-1);
  cursor: pointer;
  text-align: left;
  font-size: var(--fs-md);
}
.nav-item:hover {
  background: var(--bg-2);
  color: var(--fg-0);
}
.nav-item.on {
  background: var(--accent-soft);
  color: #cfe0ff;
}
.nav-item.off {
  opacity: 0.45;
}
.nav-item.off .tname {
  text-decoration: line-through;
}
.ico {
  width: 16px;
  text-align: center;
  font-style: normal;
  flex: none;
  font-size: 13px;
}
.dot {
  width: 9px;
  height: 9px;
  border-radius: 50%;
  flex: none;
  margin: 0 3px;
}
.tname {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.cnt {
  font-style: normal;
  font-size: var(--fs-xs);
  color: var(--fg-3);
  background: var(--bg-2);
  padding: 0 5px;
  border-radius: 8px;
}
.cnt.warn {
  color: #fcd34d;
}
.cnt.run {
  color: #93c5fd;
}
.ex {
  background: none;
  border: none;
  color: var(--fg-3);
  cursor: pointer;
  padding: 0 2px;
  font-size: 12px;
  opacity: 0;
  flex: none;
}
.nav-item:hover .ex {
  opacity: 1;
}
.ex:hover {
  color: #fca5a5;
}
.pad {
  padding: 2px 8px;
}
.tiny {
  font-size: var(--fs-xs);
}
.foot {
  border-top: 1px solid var(--line);
  padding: 7px 12px;
  display: flex;
  flex-direction: column;
  gap: 1px;
  flex: none;
}
.ver {
  font-size: var(--fs-sm);
  color: var(--ok);
}
.ver.down {
  color: var(--err);
}
</style>
