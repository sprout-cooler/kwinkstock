<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { assetApi } from '@/api'
import { assetUrl, rawUrl, streamUrl } from '@/api/client'
import { useAssetStore } from '@/stores/assets'
import { useTagStore } from '@/stores/tags'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { toast } from '@/stores/toast'
import ThumbBox from './ThumbBox.vue'
import RatingStars from './RatingStars.vue'
import ConfirmModal from './ConfirmModal.vue'
import { formatBytes, formatDuration, formatDate, formatBitrate, titleOf, KIND_LABEL } from '@/utils/format'
import type { AssetVersion } from '@/api/types'

const assets = useAssetStore()
const tags = useTagStore()
const settings = useSettingsStore()
const ui = useUiStore()

const asset = computed(() => assets.active)

/* ---------- 预览 ---------- */
const bigSrc = computed(() => (asset.value ? assetUrl(`/api/assets/${asset.value.id}/thumb`, { v: 1280, r: asset.value.updatedAt }) : ''))

type ProxyState = 'idle' | 'ready' | 'pending' | 'raw'
const proxyState = ref<ProxyState>('idle')
let proxyTimer: number | null = null
let proxyTries = 0

/**
 * 探测转码代理是否就绪:stream?proxy=1 返回 202 + {ready:false} 时轮询。
 * 设置里关闭了转码、或用户选择跳过 → 直接播原文件。
 */
async function probeProxy() {
  if (!asset.value) return
  if (settings.settings && settings.settings.transcode?.enabled === false) {
    proxyState.value = 'raw'
    return
  }
  if (asset.value.kind !== 'video' && asset.value.kind !== 'audio') return
  proxyTries = 0
  proxyState.value = 'pending'
  check()
}

function check() {
  if (proxyTimer !== null) clearTimeout(proxyTimer)
  if (!asset.value) return
  const url = assetUrl(`/api/assets/${asset.value.id}/stream`, { proxy: 1 })
  fetch(url, { headers: { Range: 'bytes=0-1' } })
    .then((res) => {
      if (res.status === 202) {
        // 转码中:继续轮询
        proxyTries += 1
        if (proxyTries > 30) {
          proxyState.value = 'raw'
          return
        }
        proxyTimer = window.setTimeout(check, 2000)
        return
      }
      if (res.ok || res.status === 206) {
        proxyState.value = 'ready'
        return
      }
      proxyState.value = 'raw'
    })
    .catch(() => {
      proxyState.value = 'raw'
    })
}

const playerSrc = computed(() => {
  if (!asset.value) return ''
  return proxyState.value === 'ready' ? streamUrl(asset.value.id, true) : rawStreamSrc.value
})
const rawStreamSrc = computed(() => (asset.value ? streamUrl(asset.value.id, false) : ''))

watch(
  () => asset.value?.id,
  () => {
    versions.value = []
    note.value = asset.value?.note || ''
    proxyState.value = 'idle'
    if (proxyTimer !== null) clearTimeout(proxyTimer)
    if (asset.value && (asset.value.kind === 'video' || asset.value.kind === 'audio')) probeProxy()
  },
)

onMounted(() => {
  if (!tags.items.length) tags.load()
  if (!settings.settings) settings.load()
  note.value = asset.value?.note || ''
  if (asset.value && (asset.value.kind === 'video' || asset.value.kind === 'audio')) probeProxy()
})

/* ---------- 元数据 ---------- */
const exifRows = computed(() => {
  const a = asset.value
  if (!a?.exif) return []
  const rows: [string, string][] = []
  if (a.exif.camera) rows.push(['相机', a.exif.camera])
  if (a.exif.shotAt) rows.push(['拍摄时间', formatDate(a.exif.shotAt)])
  if (a.exif.focalLength) rows.push(['焦距', String(a.exif.focalLength)])
  if (a.exif.iso) rows.push(['ISO', String(a.exif.iso)])
  if (a.exif.gps) rows.push(['GPS', JSON.stringify(a.exif.gps)])
  return rows
})

const metaRows = computed(() => {
  const a = asset.value
  if (!a?.meta) return []
  const m = a.meta
  const rows: [string, string][] = []
  if (a.kind === 'video') {
    if (m.videoCodec) rows.push(['视频编码', String(m.videoCodec)])
    if (m.audioCodec) rows.push(['音频编码', String(m.audioCodec)])
    if (m.container) rows.push(['容器', String(m.container)])
    if (m.bitrate) rows.push(['码率', formatBitrate(Number(m.bitrate))])
    rows.push(['分辨率', `${a.width}×${a.height}`])
    rows.push(['时长', formatDuration(a.durationMs)])
  } else if (a.kind === 'audio') {
    rows.push(['时长', formatDuration(a.durationMs)])
    if (m.sampleRate) rows.push(['采样率', `${m.sampleRate} Hz`])
    if (m.channels) rows.push(['声道', String(m.channels)])
    if (m.audioCodec) rows.push(['编码', String(m.audioCodec)])
    if (m.bitrate) rows.push(['码率', formatBitrate(Number(m.bitrate))])
  } else if (a.kind === 'font') {
    if (m.fontFamily) rows.push(['字体名称', String(m.fontFamily)])
  } else if (a.kind === 'doc') {
    if (m.pageCount) rows.push(['页数', String(m.pageCount)])
    if (a.width) rows.push(['尺寸', `${a.width}×${a.height}`])
  }
  return rows
})

/* ---------- 标签编辑 ---------- */
const tagPickerOpen = ref(false)

function hasTag(id: string) {
  return asset.value?.tags.some((t) => t.id === id) || false
}

async function addTag(id: string) {
  if (!asset.value) return
  try {
    await assetApi.addTags(asset.value.id, [id])
    const fresh = await assetApi.get(asset.value.id)
    assets.upsert(fresh)
    tags.load()
  } catch {
    /* handled */
  }
}

async function removeTag(id: string) {
  if (!asset.value) return
  try {
    await assetApi.removeTag(asset.value.id, id)
    const fresh = await assetApi.get(asset.value.id)
    assets.upsert(fresh)
  } catch {
    /* handled */
  }
}

/* ---------- 备注 ---------- */
const note = ref('')
const noteSaving = ref(false)
let noteTimer: number | null = null
function onNoteInput() {
  if (noteTimer !== null) clearTimeout(noteTimer)
  noteTimer = window.setTimeout(saveNote, 700)
}
async function saveNote() {
  if (!asset.value || note.value === asset.value.note) return
  noteSaving.value = true
  try {
    const updated = await assets.setNote(asset.value.id, note.value)
    note.value = updated.note
  } catch {
    note.value = asset.value?.note || ''
  } finally {
    noteSaving.value = false
  }
}

/* ---------- 评分 / 状态 ---------- */
async function onRating(v: number) {
  if (!asset.value) return
  try {
    await assets.setRating(asset.value.id, v)
  } catch {
    /* handled */
  }
}

const statusBusy = ref(false)
async function onStatus(e: Event) {
  if (!asset.value) return
  const v = (e.target as HTMLSelectElement).value
  statusBusy.value = true
  try {
    await assets.setStatus(asset.value.id, v)
  } catch {
    /* handled */
  } finally {
    statusBusy.value = false
  }
}

/** 下拉选项:已知状态 + 素材当前的自定义状态(不丢值) */
const statusChoices = computed(() => {
  const known = settings.statusOptions
  const cur = asset.value?.status
  if (cur && !known.some((s) => s.key === cur)) return [...known, { key: cur, label: `${cur}(自定义)`, color: '#7d8792' }]
  return known
})

/* ---------- 版本 ---------- */
const versions = ref<AssetVersion[]>([])
const versionsLoading = ref(false)
const versionOpen = ref(false)

async function loadVersions() {
  if (!asset.value) return
  versionsLoading.value = true
  try {
    const r = await assetApi.versions(asset.value.id)
    versions.value = r.items || []
  } catch {
    versions.value = []
  } finally {
    versionsLoading.value = false
  }
}

async function toggleVersions() {
  versionOpen.value = !versionOpen.value
  if (versionOpen.value && !versions.value.length) await loadVersions()
}

function jumpToVersion(v: AssetVersion) {
  // 同素材的多个文件:打开该版本原文件预览
  window.open(assetUrl(`/api/assets/${asset.value!.id}/raw`, { path: v.path }), '_blank')
}

/* ---------- 操作 ---------- */
const confirmDelete = ref(false)
const confirmPurge = ref(false)

async function doDelete() {
  if (!asset.value) return
  confirmDelete.value = false
  try {
    await assets.softDelete([asset.value.id])
    assets.activeId = null
    toast.success('已移入回收站')
  } catch {
    /* handled */
  }
}

async function doPurge() {
  if (!asset.value) return
  confirmPurge.value = false
  try {
    await assets.purgeRecords([asset.value.id])
    assets.activeId = null
    toast.success('已从库中移除该记录(磁盘文件保留)')
  } catch {
    /* handled */
  }
}

async function restore() {
  if (!asset.value) return
  try {
    await assets.restore([asset.value.id])
  } catch {
    /* handled */
  }
}

function openRaw() {
  if (asset.value) window.open(rawUrl(asset.value.id), '_blank')
}

function download() {
  if (!asset.value) return
  const a = document.createElement('a')
  a.href = rawUrl(asset.value.id)
  a.download = titleOf(asset.value)
  a.click()
}

async function rethumb() {
  if (!asset.value) return
  try {
    await assets.rethumb(asset.value.id)
  } catch {
    /* handled */
  }
}

function openLightbox() {
  if (asset.value) ui.openLightbox(asset.value.id)
}
</script>

<template>
  <aside v-if="asset" class="detail">
    <header class="dhead">
      <div class="title" :title="titleOf(asset)">{{ titleOf(asset) }}</div>
      <button class="btn ghost sm" title="灯箱查看" @click="openLightbox">⤢</button>
      <button class="btn ghost sm" title="关闭" @click="assets.activeId = null">✕</button>
    </header>

    <div class="body scroll-y">
      <!-- 预览 -->
      <div class="preview">
        <template v-if="asset.kind === 'video'">
          <video
            v-if="proxyState !== 'pending'"
            class="pv"
            controls
            preload="metadata"
            :poster="bigSrc"
            :src="playerSrc"
          />
          <div v-else class="transcoding">
            <div class="spinner" />
            <p>转码代理生成中…</p>
            <p class="hint">代理就绪后会自动切换播放,可先看原文件</p>
            <button class="btn sm" @click="proxyState = 'raw'">跳过代理,直接播原文件</button>
          </div>
          <p v-if="proxyState === 'raw'" class="hint transhint">代理未就绪,当前播放原文件</p>
        </template>

        <audio v-else-if="asset.kind === 'audio'" class="audio" controls preload="metadata" :src="playerSrc" />

        <template v-else-if="asset.kind === 'image' || asset.kind === 'psd'">
          <ThumbBox :asset="asset" :version="1280" />
        </template>

        <div v-else class="noview">
          <span class="big">{{ KIND_LABEL[asset.kind] }}</span>
          <p class="hint mono">{{ asset.ext || '无扩展名' }}</p>
          <p v-if="asset.kind === 'font'" class="hint" style="font-size: 20px">{{ asset.name }}</p>
          <p v-if="asset.meta?.fontFamily" class="hint">{{ asset.meta.fontFamily }}</p>
        </div>
      </div>

      <!-- 基本操作 -->
      <div class="ops">
        <button class="btn sm" @click="openRaw">打开原文件</button>
        <button class="btn sm" @click="download">下载</button>
        <button class="btn sm" @click="rethumb">刷新缩略图</button>
        <button v-if="!asset.deleted" class="btn sm danger" @click="confirmDelete = true">删除</button>
        <button v-else class="btn sm" @click="restore">还原</button>
      </div>

      <!-- 评分 -->
      <section class="sec">
        <h4 class="section-title">评分</h4>
        <RatingStars :model-value="asset.rating" size="md" @change="onRating" />
      </section>

      <!-- 状态 -->
      <section class="sec">
        <h4 class="section-title">状态</h4>
        <select class="select" :value="asset.status" :disabled="statusBusy" @change="onStatus">
          <option v-for="s in statusChoices" :key="s.key" :value="s.key">{{ s.label }}</option>
        </select>
      </section>

      <!-- 标签 -->
      <section class="sec">
        <h4 class="section-title">
          标签
          <button class="btn ghost sm" style="float: right" @click="tagPickerOpen = !tagPickerOpen">
            {{ tagPickerOpen ? '收起' : '＋ 添加' }}
          </button>
        </h4>
        <div class="row wrap taglist">
          <span v-for="t in asset.tags" :key="t.id" class="chip">
            <i class="dot" :style="{ background: t.color }" />{{ t.name }}
            <button title="移除" @click="removeTag(t.id)">✕</button>
          </span>
          <span v-if="!asset.tags.length" class="hint">暂无标签</span>
        </div>

        <div v-if="tagPickerOpen" class="picker card">
          <div class="row wrap">
            <button
              v-for="t in tags.items"
              :key="t.id"
              class="chip pick"
              :class="{ on: hasTag(t.id) }"
              :disabled="hasTag(t.id)"
              @click="addTag(t.id)"
            >
              <i class="dot" :style="{ background: t.color }" />{{ t.name }}
            </button>
            <span v-if="!tags.items.length" class="hint">还没有标签,去「标签管理」新建</span>
          </div>
        </div>
      </section>

      <!-- 备注 -->
      <section class="sec">
        <h4 class="section-title">备注{{ noteSaving ? '(保存中…)' : '' }}</h4>
        <textarea v-model="note" class="textarea" placeholder="可写用途、拍摄信息、交付对象…(进全文搜索)" @blur="saveNote" @input="onNoteInput" />
      </section>

      <!-- 来源 -->
      <section v-if="asset.sourceUrl" class="sec">
        <h4 class="section-title">来源 URL</h4>
        <a :href="asset.sourceUrl" target="_blank" rel="noreferrer noopener" class="src">{{ asset.sourceUrl }}</a>
      </section>

      <!-- 元数据 -->
      <section class="sec">
        <h4 class="section-title">元数据</h4>
        <dl class="kv">
          <dt>类型</dt><dd>{{ KIND_LABEL[asset.kind] }}<span v-if="asset.ext"> · {{ asset.ext }}</span></dd>
          <dt>尺寸</dt><dd>{{ asset.width ? `${asset.width} × ${asset.height}` : '—' }}</dd>
          <dt v-if="asset.durationMs">时长</dt><dd v-if="asset.durationMs">{{ formatDuration(asset.durationMs) }}</dd>
          <dt>大小</dt><dd>{{ formatBytes(asset.size) }}</dd>
          <dt>路径</dt><dd class="mono">{{ asset.path }}</dd>
          <dt>导入</dt><dd>{{ formatDate(asset.importedAt) }}</dd>
          <dt>更新</dt><dd>{{ formatDate(asset.updatedAt) }}</dd>
          <dt>sha256</dt><dd class="mono">{{ asset.sha256 }}</dd>
          <dt>缩略图</dt><dd>{{ asset.thumbStatus }}<span v-if="asset.hasProxy"> · 有转码代理</span></dd>
        </dl>
      </section>

      <section v-if="exifRows.length" class="sec">
        <h4 class="section-title">EXIF</h4>
        <dl class="kv">
          <template v-for="[k, v] in exifRows" :key="k">
            <dt>{{ k }}</dt><dd>{{ v }}</dd>
          </template>
        </dl>
      </section>

      <section v-if="metaRows.length" class="sec">
        <h4 class="section-title">{{ asset.kind === 'video' ? '视频信息' : asset.kind === 'audio' ? '音频信息' : '文件信息' }}</h4>
        <dl class="kv">
          <template v-for="[k, v] in metaRows" :key="k">
            <dt>{{ k }}</dt><dd>{{ v }}</dd>
          </template>
        </dl>
      </section>

      <!-- 版本 -->
      <section class="sec">
        <h4 class="section-title">
          版本 <span class="hint">({{ asset.versionCount }})</span>
          <button class="btn ghost sm" style="float: right" @click="toggleVersions">{{ versionOpen ? '收起' : '查看' }}</button>
        </h4>
        <div v-if="versionOpen" class="card vlist">
          <p v-if="versionsLoading" class="hint pad">加载中…</p>
          <p v-else-if="!versions.length" class="hint pad">仅一个版本</p>
          <div v-for="v in versions" :key="v.id" class="vitem">
            <span class="pill" style=" background: var(--bg-3)">v{{ v.ver }}</span>
            <span class="mono vpath">{{ v.path }}</span>
            <span class="hint">{{ formatBytes(v.size) }}</span>
            <span class="hint">{{ formatDate(v.createdAt, false) }}</span>
            <button class="btn ghost sm" @click="jumpToVersion(v)">打开</button>
          </div>
        </div>
      </section>

      <!-- 回收站操作 -->
      <section v-if="asset.deleted" class="sec danger-zone">
        <h4 class="section-title">回收站</h4>
        <p class="hint">彻底删除只会把这条记录从库里移除,<b>不会删除你磁盘上的文件</b>。</p>
        <button class="btn sm danger" style="margin-top: 6px" @click="confirmPurge = true">从库中彻底移除记录</button>
      </section>
    </div>

    <ConfirmModal
      v-if="confirmDelete"
      title="移入回收站"
      message="该素材将被移入回收站,之后可以随时还原(不会影响磁盘上的原文件)。"
      @close="confirmDelete = false"
    >
      <template #footer>
        <button class="btn" @click="confirmDelete = false">取消</button>
        <button class="btn danger" @click="doDelete">移入回收站</button>
      </template>
    </ConfirmModal>

    <ConfirmModal
      v-if="confirmPurge"
      title="从库中彻底移除"
      message="将删除数据库中的这条素材记录,不可撤销。\n\n注意:只删库记录,磁盘上的素材文件不会被删除。"
      @close="confirmPurge = false"
    >
      <template #footer>
        <button class="btn" @click="confirmPurge = false">取消</button>
        <button class="btn danger" @click="doPurge">移除记录</button>
      </template>
    </ConfirmModal>
  </aside>

  <aside v-else-if="!ui.narrow" class="detail placeholder">
    <div>
      <p class="hint">选中一个素材查看详情</p>
      <p class="hint tiny">双击缩略图可在灯箱中查看</p>
    </div>
  </aside>
</template>

<style scoped>
.detail {
  width: var(--detail-w);
  flex: none;
  background: var(--bg-1);
  border-left: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.dhead {
  height: 40px;
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 0 10px;
  border-bottom: 1px solid var(--line);
  flex: none;
}
.title {
  flex: 1;
  font-size: var(--fs-md);
  font-weight: 500;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.body {
  flex: 1;
  padding: 10px;
}
.preview {
  background: var(--bg-0);
  border-radius: var(--radius);
  overflow: hidden;
  margin-bottom: 10px;
  display: flex;
  align-items: center;
  justify-content: center;
  min-height: 150px;
  max-height: 300px;
}
.pv {
  width: 100%;
  max-height: 300px;
  display: block;
  background: #000;
}
.audio {
  width: 100%;
  padding: 10px;
}
.noview {
  padding: 26px 10px;
  text-align: center;
}
.noview .big {
  font-size: var(--fs-lg);
  color: var(--fg-1);
  display: block;
  margin-bottom: 4px;
}
.transcoding {
  padding: 26px 14px;
  text-align: center;
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
}
.transcoding p {
  margin: 0;
}
.transhint {
  padding: 0 0 6px;
  text-align: center;
}
.spinner {
  width: 22px;
  height: 22px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  margin-bottom: 4px;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.ops {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
  margin-bottom: 12px;
}
.sec {
  margin-bottom: 13px;
}
.taglist {
  gap: 4px;
}
.picker {
  margin-top: 7px;
  padding: 8px;
}
.chip.pick {
  cursor: pointer;
}
.chip.pick:disabled {
  opacity: 0.4;
  cursor: default;
}
.chip.pick.on {
  border-color: var(--accent);
  background: var(--accent-soft);
}
.src {
  color: var(--accent);
  font-size: var(--fs-sm);
  word-break: break-all;
}
.vlist {
  padding: 6px;
  max-height: 220px;
  overflow-y: auto;
}
.vitem {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 2px;
  font-size: var(--fs-sm);
  border-bottom: 1px solid var(--line-soft);
}
.vitem:last-child {
  border-bottom: none;
}
.vpath {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pad {
  padding: 6px;
  margin: 0;
}
.danger-zone {
  border: 1px solid rgba(239, 68, 68, 0.3);
  border-radius: var(--radius);
  padding: 9px;
}
.danger-zone .section-title {
  color: #fca5a5;
}
.placeholder {
  align-items: center;
  justify-content: center;
  text-align: center;
  color: var(--fg-3);
}
.tiny {
  font-size: var(--fs-xs);
}
</style>
