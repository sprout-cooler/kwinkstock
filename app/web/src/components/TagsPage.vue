<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useTagStore } from '@/stores/tags'
import { useSmartStore } from '@/stores/smartfolders'
import { useAssetStore } from '@/stores/assets'
import { useUiStore } from '@/stores/ui'
import SmartFolderDialog from './SmartFolderDialog.vue'

const tags = useTagStore()
const smart = useSmartStore()
const assets = useAssetStore()
const ui = useUiStore()

const tab = ref<'tags' | 'smart'>('tags')

onMounted(() => {
  tags.load()
  smart.load()
})

/* ---------- 标签 ---------- */
const newName = ref('')
const newColor = ref(tags.palette[0])
const busy = ref(false)
const editing = ref<string | null>(null)
const editName = ref('')
const editColor = ref('')

async function createTag() {
  if (!newName.value.trim()) return
  busy.value = true
  try {
    await tags.create(newName.value, newColor.value)
    newName.value = ''
    newColor.value = tags.palette[Math.floor(Math.random() * tags.palette.length)]
  } catch {
    /* handled */
  } finally {
    busy.value = false
  }
}

function startEdit(id: string) {
  const t = tags.byId(id)
  if (!t) return
  editing.value = id
  editName.value = t.name
  editColor.value = t.color
}

async function saveEdit() {
  if (!editing.value) return
  await tags.patch(editing.value, { name: editName.value.trim(), color: editColor.value })
  editing.value = null
}

const removing = ref<string | null>(null)
async function removeTag(id: string) {
  await tags.remove(id)
  removing.value = null
}

function filterByTag(id: string) {
  const i = assets.filter.tags.indexOf(id)
  if (i >= 0) assets.filter.tags.splice(i, 1)
  else assets.filter.tags.push(id)
  ui.view = 'library'
  ui.librarySection = 'all'
  assets.fetchList(true)
}

const totalTagged = computed(() => tags.items.reduce((s, t) => s + (t.count || 0), 0))

/* ---------- 智能文件夹 ---------- */
const sfDialog = ref(false)
const sfEditId = ref<string | null>(null)

function newSmart() {
  sfEditId.value = null
  sfDialog.value = true
}
function editSf(id: string) {
  sfEditId.value = id
  sfDialog.value = true
}
const removingSf = ref<string | null>(null)
async function removeSf(id: string) {
  await smart.remove(id)
  removingSf.value = null
}
function openSf(id: string) {
  const f = smart.items.find((x) => x.id === id)
  if (!f) return
  assets.applyQuery(f.query)
  ui.view = 'library'
  ui.librarySection = 'smart'
  assets.fetchList(true)
}
</script>

<template>
  <div class="page scroll-y">
    <header class="phead">
      <h1>标签与智能文件夹</h1>
      <div class="tabs">
        <button class="btn" :class="{ active: tab === 'tags' }" @click="tab = 'tags'">标签({{ tags.items.length }})</button>
        <button class="btn" :class="{ active: tab === 'smart' }" @click="tab = 'smart'">智能文件夹({{ smart.items.length }})</button>
      </div>
    </header>

    <!-- 标签 -->
    <template v-if="tab === 'tags'">
      <section class="card box">
        <h4 class="section-title">新建标签</h4>
        <div class="row wrap">
          <input v-model="newName" class="input" style="flex: 1; min-width: 160px" placeholder="标签名称" @keyup.enter="createTag" />
          <input v-model="newColor" type="color" class="input" style="width: 46px" />
          <div class="row">
            <button v-for="c in tags.palette" :key="c" class="swatch" :style="{ background: c }" :class="{ on: newColor === c }" @click="newColor = c" />
          </div>
          <button class="btn primary" :disabled="!newName.trim() || busy" @click="createTag">创建</button>
        </div>
        <p class="hint" style="margin: 7px 0 0">共 {{ tags.items.length }} 个标签,累计引用 {{ totalTagged }} 次</p>
      </section>

      <p v-if="tags.error" class="hint err">{{ tags.error }}</p>

      <table class="tbl">
        <thead>
          <tr>
            <th style="width: 40px" />
            <th>名称</th>
            <th style="width: 90px">素材数</th>
            <th style="width: 220px">操作</th>
          </tr>
        </thead>
        <tbody>
          <tr v-if="!tags.items.length">
            <td colspan="4" class="hint pad">还没有标签</td>
          </tr>
          <tr v-for="t in tags.items" :key="t.id">
            <template v-if="editing === t.id">
              <td><input v-model="editColor" type="color" class="input" style="width: 34px" /></td>
              <td><input v-model="editName" class="input" @keyup.enter="saveEdit" @keyup.esc="editing = null" /></td>
              <td class="dim">{{ t.count }}</td>
              <td>
                <button class="btn sm primary" @click="saveEdit">保存</button>
                <button class="btn sm ghost" @click="editing = null">取消</button>
              </td>
            </template>
            <template v-else>
              <td><i class="dot" :style="{ background: t.color }" /></td>
              <td>
                <span class="tname">{{ t.name }}</span>
              </td>
              <td class="dim">{{ t.count }}</td>
              <td>
                <button class="btn sm" @click="filterByTag(t.id)">筛选</button>
                <button class="btn sm ghost" @click="startEdit(t.id)">重命名</button>
                <button class="btn sm ghost danger" @click="removing = t.id">删除</button>
              </td>
            </template>
          </tr>
        </tbody>
      </table>
      <p class="hint">删除标签只会解除与素材的关联,不会删除任何素材。</p>
    </template>

    <!-- 智能文件夹 -->
    <template v-else>
      <div class="row" style="margin-bottom: 12px">
        <button class="btn primary" @click="newSmart">＋ 新建智能文件夹</button>
        <span class="hint">可以把当前主界面的筛选条件一键存为智能文件夹</span>
      </div>

      <p v-if="smart.error" class="hint err">{{ smart.error }}</p>

      <div class="sfgrid">
        <p v-if="!smart.items.length" class="hint">暂无智能文件夹</p>
        <div v-for="f in smart.items" :key="f.id" class="card sf">
          <div class="row">
            <span class="ficon">{{ f.icon || '⚡' }}</span>
            <span class="fname" :title="f.name">{{ f.name }}</span>
          </div>
          <div class="fcount"><b>{{ f.count }}</b> 项匹配</div>
          <div class="row fops">
            <button class="btn sm primary" @click="openSf(f.id)">打开</button>
            <button class="btn sm" @click="editSf(f.id)">编辑</button>
            <button class="btn sm ghost danger" @click="removingSf = f.id">删除</button>
          </div>
        </div>
      </div>
    </template>

    <!-- 删除确认 -->
    <div v-if="removing" class="modal-mask" @click.self="removing = null">
      <div class="modal">
        <header><span>删除标签</span></header>
        <div class="body">
          <p style="margin: 0">确定删除标签「{{ tags.byId(removing)?.name }}」吗?该标签会从 {{ tags.byId(removing)?.count }} 个素材上移除,素材本身不会被删除。</p>
        </div>
        <footer>
          <button class="btn" @click="removing = null">取消</button>
          <button class="btn danger" @click="removeTag(removing!)">删除标签</button>
        </footer>
      </div>
    </div>

    <div v-if="removingSf" class="modal-mask" @click.self="removingSf = null">
      <div class="modal">
        <header><span>删除智能文件夹</span></header>
        <div class="body"><p style="margin: 0">确定删除该智能文件夹吗?不会影响任何素材。</p></div>
        <footer>
          <button class="btn" @click="removingSf = null">取消</button>
          <button class="btn danger" @click="removeSf(removingSf!)">删除</button>
        </footer>
      </div>
    </div>

    <SmartFolderDialog v-if="sfDialog" :edit-id="sfEditId" @close="sfDialog = false" />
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
  gap: 12px;
  margin-bottom: 14px;
  flex-wrap: wrap;
}
h1 {
  font-size: 17px;
  margin: 0;
  font-weight: 600;
}
.tabs {
  display: flex;
  gap: 6px;
}
.box {
  padding: 12px;
  margin-bottom: 14px;
}
.swatch {
  width: 18px;
  height: 18px;
  border-radius: 4px;
  border: 2px solid transparent;
  cursor: pointer;
  padding: 0;
}
.swatch.on {
  border-color: var(--fg-0);
}
.tbl {
  width: 100%;
  border-collapse: collapse;
  margin-bottom: 8px;
  font-size: var(--fs-md);
}
.tbl th {
  text-align: left;
  font-size: var(--fs-xs);
  text-transform: uppercase;
  color: var(--fg-3);
  padding: 5px 8px;
  border-bottom: 1px solid var(--line);
}
.tbl td {
  padding: 5px 8px;
  border-bottom: 1px solid var(--line-soft);
  color: var(--fg-1);
}
.tbl tbody tr:hover {
  background: var(--bg-1);
}
.dot {
  display: inline-block;
  width: 11px;
  height: 11px;
  border-radius: 50%;
}
.tname {
  font-weight: 500;
  color: var(--fg-0);
}
.dim {
  color: var(--fg-2);
  font-variant-numeric: tabular-nums;
}
.pad {
  padding: 10px;
  text-align: center;
}
.err {
  color: #fca5a5;
}
.sfgrid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(212px, 1fr));
  gap: 10px;
}
.sf {
  padding: 11px;
}
.ficon {
  font-size: 16px;
}
.fname {
  font-weight: 500;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.fcount {
  font-size: var(--fs-sm);
  color: var(--fg-2);
  margin: 6px 0 9px;
}
.fcount b {
  color: var(--accent);
}
.fops {
  gap: 5px;
}
</style>
