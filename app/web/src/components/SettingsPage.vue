<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import { useUiStore } from '@/stores/ui'
import { collectorApi } from '@/api'

const settings = useSettingsStore()
const ui = useUiStore()

onMounted(() => {
  settings.load()
  settings.refreshScan()
  settings.loadToken()
})

const busy = ref(false)
async function run(fn: () => Promise<unknown>) {
  busy.value = true
  try {
    await fn()
  } catch {
    /* handled */
  } finally {
    busy.value = false
  }
}

const s = computed(() => settings.settings)

/* ---------- 状态集合 ---------- */
const stKey = ref('')
const stLabel = ref('')
const stColor = ref('#4f8cff')

async function addStatus() {
  const key = stKey.value.trim()
  if (!key) return
  await run(() => settings.addStatus(key, stLabel.value.trim() || key, stColor.value))
  stKey.value = ''
  stLabel.value = ''
}

const editKey = ref<string | null>(null)
const editLabel = ref('')
const editColor = ref('')
function startEdit(k: string, label: string, color: string) {
  editKey.value = k
  editLabel.value = label
  editColor.value = color
}
async function saveStatus(key: string) {
  await run(() => settings.updateStatusMeta(key, { label: editLabel.value, color: editColor.value }))
  editKey.value = null
}
const delKey = ref<string | null>(null)
async function removeStatus(k: string) {
  await run(() => settings.removeStatus(k))
  delKey.value = null
}

/* ---------- 采集 Token ---------- */
const showToken = ref(false)
const copied = ref(false)
async function copyToken() {
  const t = settings.token?.token
  if (!t) return
  try {
    await navigator.clipboard.writeText(t)
    copied.value = true
    setTimeout(() => (copied.value = false), 1800)
  } catch {
    showToken.value = true
  }
}
const revokeConfirm = ref(false)
async function doRevoke() {
  revokeConfirm.value = false
  await run(() => settings.revokeToken())
}

const extManifest = `{
  "manifest_version": 3,
  "name": "kwinkstock 采集器",
  "version": "1.0.0",
  "permissions": ["storage", "downloads", "contextMenus"],
  "host_permissions": ["<all_urls>"],
  "background": { "service_worker": "bg.js" }
}`
const extSnippet = `// 插件端:携带 Token 调用入库接口
const BASE = '${settings.apiBase}'
const TOKEN = '<把上方 Token 粘进来>'

async function importAssets(items) {
  const fd = new FormData()
  for (const it of items) fd.append('files', it.blob, it.filename)
  fd.append('items', JSON.stringify(items.map(it => ({
    filename: it.filename, url: it.url, note: '', tagIds: []
  }))))
  const r = await fetch(BASE + 'api/collector/import', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + TOKEN },
    body: fd,
  })
  return r.json() // { ok, data: { imported, skipped, failed } }
}`

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    copied.value = true
    setTimeout(() => (copied.value = false), 1800)
  } catch {
    /* ignore */
  }
}

/* ---------- 库信息 ---------- */
const health = computed(() => ui.health)
const scanning = ref(false)
async function scan(full: boolean) {
  scanning.value = true
  try {
    await settings.startScan(full)
  } finally {
    scanning.value = false
  }
}
async function loadCollectorTags() {
  await run(async () => {
    const r = await collectorApi.tags()
    settings.pingResult = `可预选标签 ${r.items.length} 个`
  })
}
</script>
<template>
  <div class="page scroll-y">
    <header class="phead">
      <h1>设置</h1>
      <button class="btn ghost sm" @click="settings.load()">重新加载</button>
    </header>

    <p v-if="settings.error" class="hint err">{{ settings.error }}</p>
    <p v-if="!s" class="hint">加载中…</p>

    <template v-if="s">
      <!-- 库信息 -->
      <section class="card box">
        <h4 class="section-title">素材库</h4>
        <dl class="kv" style="grid-template-columns: 110px 1fr">
          <dt>库根目录</dt><dd class="mono">{{ health?.libraryRoot || '—' }}</dd>
          <dt>库就绪</dt><dd>{{ health?.libraryReady ? '✓ 正常' : '✗ 未就绪' }}</dd>
          <dt>全文索引</dt><dd>FTS5 {{ health?.fts5 ? '✓' : '✗' }}</dd>
          <dt>转码器</dt><dd>ffmpeg {{ health?.ffmpeg ? '✓' : '✗' }}</dd>
          <dt>数据库</dt><dd>{{ health?.db || '—' }}</dd>
          <dt>后端版本</dt><dd>{{ health?.version || '—' }} · 运行 {{ Math.round((health?.uptimeSec || 0) / 60) }} 分钟</dd>
        </dl>
        <div class="row" style="margin-top: 9px">
          <button class="btn sm" :disabled="scanning" @click="scan(false)">增量扫描</button>
          <button class="btn sm" :disabled="scanning" @click="scan(true)">全量扫描</button>
          <button class="btn sm ghost" @click="settings.refreshScan()">刷新状态</button>
          <span v-if="settings.scan?.running" class="hint">扫描中:已扫 {{ settings.scan.scanned }} / 新增 {{ settings.scan.added }}</span>
        </div>
      </section>

      <!-- 状态集合 -->
      <section class="card box">
        <h4 class="section-title">状态集合</h4>
        <table class="tbl">
          <thead>
            <tr>
              <th style="width: 44px" />
              <th style="width: 130px">key</th>
              <th>显示名</th>
              <th style="width: 190px">操作</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="m in s.statusesMeta" :key="m.key">
              <template v-if="editKey === m.key">
                <td><input v-model="editColor" type="color" class="input" style="width: 32px" /></td>
                <td class="mono dim">{{ m.key }}</td>
                <td><input v-model="editLabel" class="input" @keyup.enter="saveStatus(m.key)" /></td>
                <td>
                  <button class="btn sm primary" @click="saveStatus(m.key)">保存</button>
                  <button class="btn sm ghost" @click="editKey = null">取消</button>
                </td>
              </template>
              <template v-else>
                <td><i class="dot" :style="{ background: m.color }" /></td>
                <td class="mono">{{ m.key }}</td>
                <td>{{ m.label }}</td>
                <td>
                  <button class="btn sm ghost" @click="startEdit(m.key, m.label, m.color)">改名改色</button>
                  <button class="btn sm ghost danger" @click="delKey = m.key">删除</button>
                </td>
              </template>
            </tr>
          </tbody>
        </table>
        <div class="row wrap" style="margin-top: 10px">
          <input v-model="stKey" class="input" style="width: 130px" placeholder="key(如 review)" />
          <input v-model="stLabel" class="input" style="width: 130px" placeholder="显示名" />
          <input v-model="stColor" type="color" class="input" style="width: 44px" />
          <button class="btn primary" :disabled="!stKey.trim()" @click="addStatus">新增状态</button>
        </div>
        <p class="hint" style="margin: 6px 0 0">删除状态不会改动已有素材的 status 值,该值会显示为「自定义」。</p>
      </section>

      <!-- 扫描与转码 -->
      <section class="card box">
        <h4 class="section-title">扫描与转码</h4>
        <div class="grid2">
          <div class="field">
            <label>自动扫描间隔(分钟,0 = 关闭)</label>
            <input
              class="input"
              type="number"
              min="0"
              :value="s.scanIntervalMin"
              @change="run(() => settings.save({ scanIntervalMin: Number(($event.target as HTMLInputElement).value) || 0 }))"
            />
          </div>
          <div class="field">
            <label>代理缓存上限(GB)</label>
            <input
              class="input"
              type="number"
              min="1"
              :value="s.proxyMaxGb"
              @change="run(() => settings.save({ proxyMaxGb: Number(($event.target as HTMLInputElement).value) || 1 }))"
            />
          </div>
          <div class="field">
            <label>缩略图质量(1-100)</label>
            <input
              class="input"
              type="number"
              min="1"
              max="100"
              :value="s.thumbQuality"
              @change="run(() => settings.save({ thumbQuality: Number(($event.target as HTMLInputElement).value) || 75 }))"
            />
          </div>
          <div class="field">
            <label>代理转码最大高度(px)</label>
            <input
              class="input"
              type="number"
              min="240"
              step="120"
              :value="s.transcode.maxHeight"
              @change="run(() => settings.save({ transcode: { ...s!.transcode, maxHeight: Number(($event.target as HTMLInputElement).value) || 720 } }))"
            />
          </div>
          <div class="field">
            <label>代理 CRF(18 更好 / 28 更快)</label>
            <input
              class="input"
              type="number"
              min="14"
              max="34"
              :value="s.transcode.crf"
              @change="run(() => settings.save({ transcode: { ...s!.transcode, crf: Number(($event.target as HTMLInputElement).value) || 23 } }))"
            />
          </div>
          <div class="field">
            <label>代理转码开关</label>
            <label class="ck">
              <input
                type="checkbox"
                :checked="s.transcode.enabled"
                @change="run(() => settings.save({ transcode: { ...s!.transcode, enabled: ($event.target as HTMLInputElement).checked } }))"
              />
              启用转码代理(关闭后直接播放原文件)
            </label>
          </div>
        </div>
        <p v-if="health && !health.ffmpeg" class="warn">未检测到 ffmpeg,转码代理不可用,播放将回退原文件。</p>
      </section>

      <!-- 采集插件 -->
      <section class="card box">
        <h4 class="section-title">采集插件设置</h4>
        <p class="hint" style="margin-top: 0">
          采集 Token 供浏览器插件调用入库接口使用(接口不走网关登录态,靠
          <code class="mono">Authorization: Bearer &lt;token&gt;</code> 鉴权)。
        </p>

        <div class="tokenbox">
          <div class="row wrap">
            <code class="mono tok">{{ showToken ? settings.token?.token || '(尚未生成)' : '•'.repeat(28) }}</code>
            <button class="btn sm" @click="showToken = !showToken">{{ showToken ? '隐藏' : '显示' }}</button>
            <button class="btn sm" :disabled="!settings.token" @click="copyToken()">{{ copied ? '已复制' : '复制 Token' }}</button>
            <button class="btn sm" :disabled="busy" @click="run(() => settings.rotateToken())">轮换</button>
            <button class="btn sm danger" :disabled="busy" @click="revokeConfirm = true">吊销</button>
          </div>
          <dl class="kv" style="grid-template-columns: 92px 1fr; margin-top: 9px">
            <dt>创建时间</dt><dd>{{ settings.token?.createdAt || '—' }}</dd>
            <dt>最近使用</dt><dd>{{ settings.token?.lastUsedAt || '从未使用' }}</dd>
            <dt>权限范围</dt><dd>{{ settings.token?.scopes?.join(', ') || '(全部)' }}</dd>
          </dl>
        </div>

        <div class="row wrap" style="margin-top: 10px">
          <button class="btn sm primary" :disabled="!settings.token || busy" @click="run(() => settings.testPing())">测试连通性(ping)</button>
          <button class="btn sm" :disabled="busy" @click="loadCollectorTags">拉取可预选标签</button>
          <span v-if="settings.pingResult" class="hint">{{ settings.pingResult }}</span>
        </div>

        <div class="guides">
          <div class="guide">
            <div class="row">
              <b>API 地址</b>
              <button class="btn ghost sm" @click="copy(settings.apiBase)">复制</button>
            </div>
            <code class="mono block">{{ settings.apiBase }}</code>
            <p class="hint">生产环境经 fnOS 统一网关同源访问;本机调试为 http://127.0.0.1:8787/api。</p>
          </div>

          <div class="guide">
            <div class="row">
              <b>插件 manifest.json</b>
              <button class="btn ghost sm" @click="copy(extManifest)">复制</button>
            </div>
            <pre class="mono block">{{ extManifest }}</pre>
          </div>

          <div class="guide">
            <div class="row">
              <b>入库调用示例</b>
              <button class="btn ghost sm" @click="copy(extSnippet)">复制</button>
            </div>
            <pre class="mono block">{{ extSnippet }}</pre>
          </div>
        </div>

        <ol class="steps">
          <li>复制上面的 Token,填入插件配置(或插件设置页)。</li>
          <li>把 <code class="mono">{{ settings.apiBase }}</code> 设为插件的 API 基址。</li>
          <li>点「测试连通性」确认 <code class="mono">GET /collector/ping</code> 返回 ok。</li>
          <li>在目标网页右键「采集到 kwinkstock」,文件按 sha256 去重后写入 <code class="mono">collected/YYYY/MM/</code>。</li>
          <li>回主界面点「刷新」,或等自动扫描入库。</li>
        </ol>
      </section>
    </template>

    <div v-if="delKey" class="modal-mask" @click.self="delKey = null">
      <div class="modal">
        <header><span>删除状态</span></header>
        <div class="body">
          <p style="margin: 0">删除状态「{{ delKey }}」后,素材筛选将无法再按它筛选。已有素材上的 status 值不会被改动,仍显示为「自定义」。</p>
        </div>
        <footer>
          <button class="btn" @click="delKey = null">取消</button>
          <button class="btn danger" @click="removeStatus(delKey)">删除</button>
        </footer>
      </div>
    </div>

    <div v-if="revokeConfirm" class="modal-mask" @click.self="revokeConfirm = false">
      <div class="modal">
        <header><span>吊销采集 Token</span></header>
        <div class="body">
          <p style="margin: 0">吊销后所有使用该 Token 的插件会立即失去入库权限,需要重新生成并同步到插件。</p>
        </div>
        <footer>
          <button class="btn" @click="revokeConfirm = false">取消</button>
          <button class="btn danger" @click="doRevoke">吊销</button>
        </footer>
      </div>
    </div>
  </div>
</template>

<style scoped>
.page {
  flex: 1;
  padding: 16px;
  min-height: 0;
}
.phead {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 14px;
}
h1 {
  font-size: 17px;
  margin: 0;
  font-weight: 600;
}
.box {
  padding: 13px;
  margin-bottom: 14px;
}
.grid2 {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 4px 16px;
}
@media (max-width: 780px) {
  .grid2 {
    grid-template-columns: 1fr;
  }
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  font-size: var(--fs-md);
}
.tbl th {
  text-align: left;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  color: var(--fg-3);
  padding: 4px 8px;
  border-bottom: 1px solid var(--line);
}
.tbl td {
  padding: 4px 8px;
  border-bottom: 1px solid var(--line-soft);
  color: var(--fg-1);
}
.dot {
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 50%;
}
.dim {
  color: var(--fg-2);
}
.err {
  color: #fca5a5;
}
.warn {
  color: #fcd34d;
  font-size: var(--fs-sm);
  margin: 8px 0 0;
}
.ck {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: var(--fs-sm);
  color: var(--fg-1);
  cursor: pointer;
}
.tokenbox {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 10px;
  background: var(--bg-0);
}
.tok {
  flex: 1;
  min-width: 180px;
  word-break: break-all;
}
.guides {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
  gap: 10px;
  margin-top: 14px;
}
.guide {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 9px;
  background: var(--bg-0);
}
.guide b {
  font-size: var(--fs-sm);
}
.block {
  display: block;
  margin: 6px 0;
  white-space: pre-wrap;
  max-height: 190px;
  overflow: auto;
  color: var(--fg-1);
}
code {
  background: var(--bg-0);
  padding: 0 3px;
  border-radius: 3px;
}
.steps {
  margin: 14px 0 0;
  padding-left: 20px;
  color: var(--fg-2);
  font-size: var(--fs-md);
  line-height: 1.9;
}
</style>
