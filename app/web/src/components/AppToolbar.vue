<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount } from 'vue'
import { assetApi } from '@/api'
import { useAssetStore } from '@/stores/assets'
import { useTagStore } from '@/stores/tags'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import { toast } from '@/stores/toast'
import { KIND_LABEL } from '@/utils/format'
import type { AssetKind } from '@/api/types'

const assets = useAssetStore()
const tags = useTagStore()
const ui = useUiStore()
const settings = useSettingsStore()

const KINDS: AssetKind[] = ['image', 'video', 'audio', 'doc', 'font', 'psd', 'lut', 'other']

const search = ref('')
let searchTimer: number | null = null

watch(search, (v) => {
  if (searchTimer !== null) clearTimeout(searchTimer)
  searchTimer = window.setTimeout(() => {
    assets.filter.q = v
    assets.fetchList(true)
  }, 320)
})

onMounted(() => {
  search.value = assets.filter.q
  tags.load()
  settings.load().then(() => settings.refreshScan())
})

onBeforeUnmount(() => {
  if (searchTimer !== null) clearTimeout(searchTimer)
})

const panelRef = ref<HTMLElement | null>(null)
function onDocClick(e: MouseEvent) {
  if (panelRef.value && !panelRef.value.contains(e.target as Node)) ui.filterOpen = false
}
onMounted(() => document.addEventListener('mousedown', onDocClick))
onBeforeUnmount(() => document.removeEventListener('mousedown', onDocClick))

// 草稿:打开弹层时拷贝当前筛选,点应用才生效
const draft = ref({ ...assets.filter })
watch(
  () => ui.filterOpen,
  (open) => {
    if (open) draft.value = JSON.parse(JSON.stringify(assets.filter))
  },
)

function applyDraft() {
  assets.filter = JSON.parse(JSON.stringify(draft.value))
  ui.filterOpen = false
  assets.fetchList(true)
}

function clearDraft() {
  draft.value = {
    kind: '',
    tags: [],
    excludeTags: [],
    ratingMin: 0,
    status: '',
    q: '',
    minWidth: 0,
    minHeight: 0,
    minDurationMs: 0,
    maxDurationMs: 0,
    from: '',
    to: '',
    sourceOnly: false,
    trash: false,
    sort: 'importedAt',
    order: 'desc',
  }
}

const draftTagIds = computed(() => draft.value.tags)
function toggleDraftTag(id: string) {
  const i = draftTagIds.value.indexOf(id)
  if (i >= 0) draft.value.tags.splice(i, 1)
  else draft.value.tags.push(id)
}

const activeChips = computed(() => {
  const f = assets.filter
  const out: { label: string; on: () => void }[] = []
  if (f.kind) out.push({ label: KIND_LABEL[f.kind], on: () => { f.kind = ''; assets.fetchList(true) } })
  for (const id of f.tags) {
    const t = tags.byId(id)
    out.push({ label: t?.name || id, on: () => { f.tags = f.tags.filter((x) => x !== id); assets.fetchList(true) } })
  }
  for (const id of f.excludeTags) {
    const t = tags.byId(id)
    out.push({ label: `非 ${t?.name || id}`, on: () => { f.excludeTags = f.excludeTags.filter((x) => x !== id); assets.fetchList(true) } })
  }
  if (f.ratingMin) out.push({ label: `评分 ≥ ${f.ratingMin}`, on: () => { f.ratingMin = 0; assets.fetchList(true) } })
  if (f.status) out.push({ label: `状态 ${settings.statusLabel(f.status)}`, on: () => { f.status = ''; assets.fetchList(true) } })
  if (f.minWidth) out.push({ label: `宽 ≥ ${f.minWidth}`, on: () => { f.minWidth = 0; assets.fetchList(true) } })
  if (f.minHeight) out.push({ label: `高 ≥ ${f.minHeight}`, on: () => { f.minHeight = 0; assets.fetchList(true) } })
  if (f.minDurationMs) out.push({ label: `时长 ≥ ${f.minDurationMs}ms`, on: () => { f.minDurationMs = 0; assets.fetchList(true) } })
  if (f.maxDurationMs) out.push({ label: `时长 ≤ ${f.maxDurationMs}ms`, on: () => { f.maxDurationMs = 0; assets.fetchList(true) } })
  if (f.from) out.push({ label: `导入 ≥ ${f.from}`, on: () => { f.from = ''; assets.fetchList(true) } })
  if (f.to) out.push({ label: `导入 ≤ ${f.to}`, on: () => { f.to = ''; assets.fetchList(true) } })
  if (f.sourceOnly) out.push({ label: '有来源', on: () => { f.sourceOnly = false; assets.fetchList(true) } })
  return out
})

const densityValue = computed({
  get: () => ui.density,
  set: (v: number) => (ui.density = v),
})

const sortValue = computed({
  get: () => assets.filter.sort,
  set: (v: any) => {
    assets.filter.sort = v
    assets.fetchList(true)
  },
})
const orderValue = computed({
  get: () => assets.filter.order,
  set: (v: any) => {
    assets.filter.order = v
    assets.fetchList(true)
  },
})

function toggleSelectMode() {
  if (assets.selectionMode) assets.exitSelection()
  else assets.selectionMode = true
}

const fileInput = ref<HTMLInputElement | null>(null)
const uploading = ref(false)
async function onUpload(e: Event) {
  const input = e.target as HTMLInputElement
  const files = Array.from(input.files || [])
  if (!files.length) return
  uploading.value = true
  try {
    const r = await assetApi.upload(files)
    toast.success(`已上传 ${r.items.length} 个文件`)
    assets.fetchList(true)
    tags.load()
  } catch {
    /* toast 已在 client 内处理 */
  } finally {
    uploading.value = false
    input.value = ''
  }
}
</script>

<template>
  <header class="toolbar">
    <div class="search-wrap">
      <span class="ico">⌕</span>
      <input v-model="search" class="search" type="search" placeholder="全文搜索:文件名 / 路径 / 备注(FTS)" />
    </div>

    <div ref="panelRef" class="filter-wrap">
      <button class="btn" :class="{ active: assets.filterActive }" @click="ui.filterOpen = !ui.filterOpen">
        筛选<span v-if="assets.filterActive" class="badge">{{ activeChips.length }}</span>
      </button>

      <div v-if="ui.filterOpen" class="popover panel">
        <div class="pgrid">
          <div class="field">
            <label>类型</label>
            <select v-model="draft.kind" class="select">
              <option value="">全部类型</option>
              <option v-for="k in KINDS" :key="k" :value="k">{{ KIND_LABEL[k] }}</option>
            </select>
          </div>

          <div class="field">
            <label>状态</label>
            <select v-model="draft.status" class="select">
              <option value="">全部状态</option>
              <option v-for="s in settings.statusOptions" :key="s.key" :value="s.key">{{ s.label }}</option>
            </select>
          </div>

          <div class="field">
            <label>最低评分:{{ draft.ratingMin || '不限' }}</label>
            <input v-model.number="draft.ratingMin" type="range" min="0" max="5" step="1" class="range" />
          </div>

          <div class="field">
            <label>标签(多选 AND)</label>
            <div class="tagpick">
              <button
                v-for="t in tags.items"
                :key="t.id"
                class="chip pick"
                :class="{ on: draft.tags.includes(t.id) }"
                @click="toggleDraftTag(t.id)"
              >
                <i class="dot" :style="{ background: t.color }" />{{ t.name }}
              </button>
              <span v-if="!tags.items.length" class="hint">暂无标签</span>
            </div>
          </div>

          <div class="field">
            <label>分辨率下限(短边 px)</label>
            <div class="row">
              <input v-model.number="draft.minWidth" type="number" min="0" class="input" placeholder="宽 ≥" />
              <input v-model.number="draft.minHeight" type="number" min="0" class="input" placeholder="高 ≥" />
            </div>
          </div>

          <div class="field">
            <label>时长区间(ms)</label>
            <div class="row">
              <input v-model.number="draft.minDurationMs" type="number" min="0" class="input" placeholder="≥" />
              <input v-model.number="draft.maxDurationMs" type="number" min="0" class="input" placeholder="≤" />
            </div>
          </div>

          <div class="field">
            <label>导入时间区间</label>
            <div class="row">
              <input v-model="draft.from" type="date" class="input" />
              <input v-model="draft.to" type="date" class="input" />
            </div>
          </div>

          <div class="field">
            <label>来源</label>
            <label class="ck"><input v-model="draft.sourceOnly" type="checkbox" />仅有来源 URL 的素材</label>
          </div>
        </div>

        <div class="pfoot">
          <button class="btn ghost" @click="clearDraft">清空</button>
          <div class="spacer" />
          <button class="btn" @click="ui.filterOpen = false">取消</button>
          <button class="btn primary" @click="applyDraft">应用筛选</button>
        </div>
      </div>
    </div>

    <div class="divider" />

    <select v-model="sortValue" class="select slim" title="排序字段">
      <option value="importedAt">导入时间</option>
      <option value="updatedAt">更新时间</option>
      <option value="name">名称</option>
      <option value="rating">评分</option>
      <option value="size">大小</option>
    </select>
    <button class="btn sm" :title="assets.filter.order === 'desc' ? '当前:降序' : '当前:升序'" @click="orderValue = assets.filter.order === 'desc' ? 'asc' : 'desc'">
      {{ assets.filter.order === 'desc' ? '↓' : '↑' }}
    </button>

    <div class="divider" />

    <div class="density" title="网格密度">
      <span class="hint">密度</span>
      <input v-model.number="densityValue" type="range" min="140" max="420" step="20" class="range" style="width: 84px" />
    </div>

    <div class="divider" />

    <button class="btn sm" :class="{ active: ui.viewMode === 'grid' }" title="网格视图" @click="ui.viewMode = 'grid'">▦</button>
    <button class="btn sm" :class="{ active: ui.viewMode === 'list' }" title="列表视图" @click="ui.viewMode = 'list'">☰</button>

    <div class="divider" />

    <button class="btn sm" :class="{ active: assets.selectionMode }" @click="toggleSelectMode">
      {{ assets.selectionMode ? `退出选择(${assets.selectedCount})` : '批量选择' }}
    </button>
    <button class="btn sm" :disabled="uploading" @click="fileInput?.click()">{{ uploading ? '上传中…' : '上传' }}</button>
    <input ref="fileInput" type="file" multiple hidden @change="onUpload" />

    <div class="spacer" />
    <span class="hint count">{{ assets.items.length }} 项<span v-if="assets.hasMore">+</span></span>
    <button class="btn sm ghost" title="刷新" @click="assets.reload(); tags.load()">⟳</button>
  </header>

  <div v-if="activeChips.length" class="chipsbar">
    <span class="hint">已筛选:</span>
    <span v-for="(c, i) in activeChips" :key="i" class="chip">{{ c.label }}<button @click="c.on()">✕</button></span>
    <button class="btn ghost sm" @click="assets.reset()">全部清除</button>
  </div>
</template>

<style scoped>
.toolbar {
  height: var(--toolbar-h);
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 0 12px;
  background: var(--bg-1);
  border-bottom: 1px solid var(--line);
  flex: none;
  position: relative;
  z-index: 30;
}
.search-wrap {
  position: relative;
  width: 280px;
  flex: none;
}
.search-wrap .ico {
  position: absolute;
  left: 8px;
  top: 50%;
  transform: translateY(-50%);
  color: var(--fg-3);
  font-size: 15px;
}
.search {
  width: 100%;
  padding: 5px 8px 5px 26px;
  background: var(--bg-0);
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  outline: none;
}
.search:focus {
  border-color: var(--accent);
}
.filter-wrap {
  position: relative;
}
.badge {
  display: inline-block;
  min-width: 15px;
  height: 15px;
  line-height: 15px;
  padding: 0 3px;
  margin-left: 2px;
  border-radius: 8px;
  background: var(--accent);
  color: #fff;
  font-size: 10px;
  text-align: center;
}
.panel {
  left: 0;
  top: calc(100% + 6px);
  width: 560px;
  max-height: 74vh;
  overflow-y: auto;
  padding: 14px;
}
.pgrid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 14px;
}
.pfoot {
  display: flex;
  gap: 8px;
  align-items: center;
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px solid var(--line);
}
.slim {
  width: auto;
  padding: 4px 6px;
}
.divider {
  width: 1px;
  height: 20px;
  background: var(--line);
  flex: none;
}
.density {
  display: flex;
  align-items: center;
  gap: 5px;
}
.range {
  accent-color: var(--accent);
  height: 16px;
}
.tagpick {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  max-height: 96px;
  overflow-y: auto;
}
.chip.pick {
  cursor: pointer;
}
.chip.pick.on {
  border-color: var(--accent);
  background: var(--accent-soft);
  color: #cfe0ff;
}
.ck {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-sm);
  color: var(--fg-1);
  cursor: pointer;
}
.count {
  white-space: nowrap;
}
.chipsbar {
  display: flex;
  align-items: center;
  gap: 5px;
  padding: 5px 12px;
  background: var(--bg-1);
  border-bottom: 1px solid var(--line);
  flex: none;
  flex-wrap: wrap;
}
</style>
