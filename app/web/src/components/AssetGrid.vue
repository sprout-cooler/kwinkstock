<script setup lang="ts">
import { computed, ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useAssetStore } from '@/stores/assets'
import { useUiStore } from '@/stores/ui'
import { useSettingsStore } from '@/stores/settings'
import ThumbBox from './ThumbBox.vue'
import RatingStars from './RatingStars.vue'
import EmptyState from './EmptyState.vue'
import { formatBytes, formatDurationShort, titleOf, KIND_LABEL } from '@/utils/format'

const assets = useAssetStore()
const ui = useUiStore()
const settings = useSettingsStore()

const scroller = ref<HTMLElement | null>(null)
let io: IntersectionObserver | null = null

const sentinel = ref<HTMLElement | null>(null)

onMounted(() => {
  io = new IntersectionObserver(
    (entries) => {
      if (entries.some((e) => e.isIntersecting)) assets.loadMore()
    },
    { rootMargin: '600px 0px' },
  )
  if (sentinel.value) io.observe(sentinel.value)
})
onBeforeUnmount(() => io?.disconnect())

const colWidth = computed(() => ui.density)

const gridStyle = computed(() => ({
  gridTemplateColumns: `repeat(auto-fill, minmax(${colWidth.value}px, 1fr))`,
}))

const listStyle = computed(() => ({}))

// 瀑布流:按素材自身宽高比决定卡片高,靠 CSS aspect-ratio + object-fit cover
function ratio(a: { width: number; height: number }) {
  if (!a.width || !a.height) return 1
  return Math.max(0.35, Math.min(2.4, a.width / a.height))
}

function onCardClick(id: string, e: MouseEvent) {
  if (assets.selectionMode || e.shiftKey || e.metaKey || e.ctrlKey) {
    assets.toggleSelect(id)
    return
  }
  assets.activeId = assets.activeId === id ? null : id
}

function onCardDblClick(id: string) {
  ui.openLightbox(id)
}

const showSkeleton = computed(() => assets.loading && assets.items.length === 0)
const skeletons = Array.from({ length: 18 }, (_, i) => i)
const skRatios = [0.75, 1.33, 1, 0.6, 1.5, 1.2, 0.8, 1.6]

watch(
  () => assets.selectionMode,
  (on) => {
    if (!on) assets.clearSelection()
  },
)

async function ensureSettings() {
  if (!settings.settings) await settings.load()
}
onMounted(ensureSettings)

const showStatusDot = computed(() => !!settings.settings)
const statusMeta = (key: string) => settings.statusOptions.find((s) => s.key === key)

const gridRef = ref<HTMLElement | null>(null)
async function focusSelected() {
  await nextTick()
  const el = gridRef.value?.querySelector('.card.sel .check') as HTMLElement | null
  el?.focus()
}
defineExpose({ focusSelected })
</script>

<template>
  <div ref="scroller" class="scroller scroll-y">
    <!-- 空状态 / 错误 -->
    <EmptyState v-if="!assets.loading && assets.items.length === 0" />

    <template v-else>
      <!-- 网格视图 -->
      <div v-if="ui.viewMode === 'grid'" ref="gridRef" class="grid" :style="gridStyle">
        <div
          v-for="a in assets.items"
          :key="a.id"
          class="card"
          :class="{ sel: assets.isSelected(a.id), active: assets.activeId === a.id }"
          :style="{ '--ratio': ratio(a) }"
          @click="onCardClick(a.id, $event)"
          @dblclick="onCardDblClick(a.id)"
        >
          <div class="frame">
            <ThumbBox :asset="a" />
            <div class="overlay">
              <label v-if="assets.selectionMode" class="check" @click.stop>
                <input type="checkbox" :checked="assets.isSelected(a.id)" @change="assets.toggleSelect(a.id)" />
              </label>
              <span v-else class="rating-mini">
                <RatingStars :model-value="a.rating" readonly size="sm" />
              </span>
            </div>
            <span v-if="a.durationMs > 0" class="dur">{{ formatDurationShort(a.durationMs) }}</span>
            <span v-if="showStatusDot && statusMeta(a.status)" class="statusdot" :style="{ background: statusMeta(a.status)!.color }" :title="statusMeta(a.status)!.label" />
            <span v-if="a.deleted" class="trashmark">回收站</span>
          </div>
          <div class="meta">
            <div class="t" :title="titleOf(a)">{{ titleOf(a) }}</div>
            <div class="s">
              <span>{{ KIND_LABEL[a.kind] }}</span>
              <span v-if="a.width">{{ a.width }}×{{ a.height }}</span>
              <span v-else>{{ formatBytes(a.size) }}</span>
            </div>
          </div>
        </div>

        <template v-if="showSkeleton">
          <div v-for="i in skeletons" :key="'sk' + i" class="card sk">
            <div class="frame skeleton" :style="{ aspectRatio: skRatios[i % skRatios.length] }" />
            <div class="meta">
              <div class="t skeleton" style="height: 10px; width: 70%" />
            </div>
          </div>
        </template>
      </div>

      <!-- 列表视图 -->
      <table v-else class="list" :style="listStyle">
        <thead>
          <tr>
            <th style="width: 46px" />
            <th>名称</th>
            <th style="width: 62px">类型</th>
            <th style="width: 104px">评分</th>
            <th style="width: 96px">状态</th>
            <th style="width: 108px">尺寸</th>
            <th style="width: 88px">大小</th>
            <th style="width: 122px">导入时间</th>
          </tr>
        </thead>
        <tbody>
          <tr
            v-for="a in assets.items"
            :key="a.id"
            :class="{ sel: assets.isSelected(a.id), active: assets.activeId === a.id }"
            @click="onCardClick(a.id, $event)"
            @dblclick="onCardDblClick(a.id)"
          >
            <td @click.stop>
              <label v-if="assets.selectionMode" class="ck">
                <input type="checkbox" :checked="assets.isSelected(a.id)" @change="assets.toggleSelect(a.id)" />
              </label>
            </td>
            <td>
              <div class="cellname">
                <span class="thumb-mini"><ThumbBox :asset="a" /></span>
                <span class="nm" :title="titleOf(a)">{{ titleOf(a) }}</span>
              </div>
            </td>
            <td class="dim">{{ KIND_LABEL[a.kind] }}</td>
            <td @click.stop><RatingStars :model-value="a.rating" readonly size="sm" /></td>
            <td>
              <span v-if="statusMeta(a.status)" class="pill" :style="{ background: statusMeta(a.status)!.color + '33', color: statusMeta(a.status)!.color }">
                {{ statusMeta(a.status)!.label }}
              </span>
              <span v-else class="dim">{{ a.status }}</span>
            </td>
            <td class="dim">{{ a.width ? `${a.width}×${a.height}` : '—' }}</td>
            <td class="dim">{{ formatBytes(a.size) }}</td>
            <td class="dim">{{ new Date(a.importedAt).toLocaleString() }}</td>
          </tr>
          <tr v-for="i in (showSkeleton ? skeletons : [])" :key="'lsk' + i" class="sk-row">
            <td /><td class="skeleton" style="height: 12px" /><td /><td /><td /><td /><td /><td />
          </tr>
        </tbody>
      </table>

      <!-- 加载更多哨兵 -->
      <div ref="sentinel" class="sentinel">
        <span v-if="assets.loadingMore" class="hint">加载中…</span>
        <span v-else-if="assets.hasMore" class="hint">滚动加载更多</span>
        <span v-else-if="assets.items.length" class="hint">— 已全部加载 —</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.scroller {
  flex: 1;
  padding: 12px;
  min-height: 0;
}
.grid {
  display: grid;
  gap: 12px;
}
.card {
  background: var(--bg-1);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  overflow: hidden;
  cursor: pointer;
  transition: border-color 0.12s, transform 0.12s;
}
.card:hover {
  border-color: #3d4650;
}
.card.active {
  border-color: var(--accent);
  box-shadow: 0 0 0 1px var(--accent);
}
.card.sel {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.frame {
  position: relative;
  aspect-ratio: var(--ratio, 1);
  background: var(--bg-2);
  overflow: hidden;
}
.overlay {
  position: absolute;
  top: 5px;
  left: 6px;
  z-index: 2;
  display: flex;
  align-items: center;
}
.check {
  display: flex;
  cursor: pointer;
  background: rgba(0, 0, 0, 0.4);
  border-radius: 4px;
  padding: 3px;
}
.check input,
.ck input {
  accent-color: var(--accent);
  cursor: pointer;
  margin: 0;
}
.rating-mini {
  background: rgba(0, 0, 0, 0.42);
  border-radius: 4px;
  padding: 1px 3px;
  opacity: 0;
  transition: opacity 0.12s;
}
.card:hover .rating-mini {
  opacity: 1;
}
.dur {
  position: absolute;
  right: 5px;
  bottom: 5px;
  background: rgba(0, 0, 0, 0.68);
  padding: 0 4px;
  border-radius: 3px;
  font-size: var(--fs-xs);
  font-variant-numeric: tabular-nums;
}
.statusdot {
  position: absolute;
  left: 6px;
  bottom: 6px;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  box-shadow: 0 0 0 1.5px rgba(0, 0, 0, 0.55);
}
.trashmark {
  position: absolute;
  left: 50%;
  top: 50%;
  transform: translate(-50%, -50%);
  background: rgba(239, 68, 68, 0.82);
  padding: 2px 8px;
  border-radius: 4px;
  font-size: var(--fs-sm);
}
.meta {
  padding: 5px 7px 6px;
}
.t {
  font-size: var(--fs-sm);
  color: var(--fg-0);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.s {
  display: flex;
  gap: 6px;
  font-size: var(--fs-xs);
  color: var(--fg-3);
  margin-top: 1px;
}
.sk .frame {
  animation: none;
}

/* ---- 列表视图 ---- */
.list {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-sm);
}
.list th {
  text-align: left;
  font-weight: 600;
  color: var(--fg-3);
  font-size: var(--fs-xs);
  text-transform: uppercase;
  letter-spacing: 0.05em;
  padding: 5px 8px;
  border-bottom: 1px solid var(--line);
  position: sticky;
  top: -12px;
  background: var(--bg-0);
  z-index: 1;
}
.list td {
  padding: 4px 8px;
  border-bottom: 1px solid var(--line-soft);
  color: var(--fg-1);
  vertical-align: middle;
}
.list tbody tr {
  cursor: pointer;
}
.list tbody tr:hover {
  background: var(--bg-1);
}
.list tbody tr.sel {
  background: var(--accent-soft);
}
.list tbody tr.active {
  background: var(--accent-soft);
  box-shadow: inset 2px 0 0 var(--accent);
}
.cellname {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.thumb-mini {
  width: 40px;
  height: 30px;
  flex: none;
  border-radius: 3px;
  overflow: hidden;
  background: var(--bg-2);
}
.nm {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.dim {
  color: var(--fg-2);
  font-variant-numeric: tabular-nums;
}
.ck {
  display: flex;
}
.sk-row td {
  height: 24px;
}
.sentinel {
  display: flex;
  justify-content: center;
  padding: 18px 0 8px;
}
</style>
