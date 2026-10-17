<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useSmartStore } from '@/stores/smartfolders'
import { useAssetStore } from '@/stores/assets'
import { KIND_LABEL } from '@/utils/format'
import type { AssetKind, SmartQuery } from '@/api/types'

const props = defineProps<{ editId: string | null }>()
const emit = defineEmits<{ (e: 'close'): void }>()

const smart = useSmartStore()
const assets = useAssetStore()

const ICONS = ['⚡', '⭐', '📁', '🎯', '🔥', '🎬', '🎨', '🕐']

const target = computed(() => smart.items.find((f) => f.id === props.editId) || null)
const isEdit = computed(() => !!target.value)

const name = ref('')
const icon = ref('⚡')
// 默认存当前筛选条件
const query = ref<SmartQuery>(assets.currentSmartQuery())
const busy = ref(false)

onMounted(() => {
  if (props.editId) {
    if (!smart.items.length) smart.load()
    const t = smart.items.find((f) => f.id === props.editId)
    if (t) {
      name.value = t.name
      icon.value = t.icon || '⚡'
      query.value = { ...(t.query || {}) }
    }
  } else {
    name.value = ''
    icon.value = '⚡'
    query.value = assets.currentSmartQuery()
  }
})

const KINDS: AssetKind[] = ['image', 'video', 'audio', 'doc', 'font', 'psd', 'lut', 'other']

async function save() {
  if (!name.value.trim()) return
  busy.value = true
  try {
    if (isEdit.value) await smart.patch(target.value!.id, { name: name.value.trim(), query: query.value, icon: icon.value })
    else await smart.create(name.value.trim(), query.value, icon.value)
    emit('close')
  } catch {
    /* handled */
  } finally {
    busy.value = false
  }
}

async function del() {
  if (!isEdit.value) return
  busy.value = true
  try {
    await smart.remove(target.value!.id)
    emit('close')
  } catch {
    /* handled */
  } finally {
    busy.value = false
  }
}

// 条件摘要
const summary = computed(() => {
  const q = query.value as Record<string, any>
  const parts: string[] = []
  if (q.kind) parts.push(`类型=${KIND_LABEL[q.kind as AssetKind] || q.kind}`)
  if (q.tag?.length) parts.push(`标签 ${q.tag.length} 个(AND)`)
  if (q.excludeTag?.length) parts.push(`排除标签 ${q.excludeTag.length} 个`)
  if (q.ratingMin) parts.push(`评分≥${q.ratingMin}`)
  if (q.status) parts.push(`状态=${q.status}`)
  if (q.q) parts.push(`关键词="${q.q}"`)
  if (q.minWidth) parts.push(`宽≥${q.minWidth}`)
  if (q.minHeight) parts.push(`高≥${q.minHeight}`)
  if (q.minDurationMs) parts.push(`时长≥${q.minDurationMs}ms`)
  if (q.maxDurationMs) parts.push(`时长≤${q.maxDurationMs}ms`)
  if (q.from) parts.push(`导入≥${new Date(q.from).toLocaleDateString()}`)
  if (q.to) parts.push(`导入≤${new Date(q.to).toLocaleDateString()}`)
  if (q.source) parts.push('仅有来源')
  if (q.trash) parts.push('回收站')
  return parts.length ? parts : ['(无条件 = 全部素材)']
})

function useCurrentFilter() {
  query.value = assets.currentSmartQuery()
}

function clearAll() {
  query.value = {}
}
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal wide">
      <header>
        <span>{{ isEdit ? '编辑智能文件夹' : '新建智能文件夹' }}</span>
        <button class="btn ghost sm" @click="emit('close')">✕</button>
      </header>

      <div class="body">
        <div class="field">
          <label>名称</label>
          <input v-model="name" class="input" placeholder="例如:本周精选视频" @keyup.enter="save" />
        </div>

        <div class="field">
          <label>图标</label>
          <div class="row wrap">
            <button v-for="i in ICONS" :key="i" class="btn sm" :class="{ active: icon === i }" @click="icon = i">{{ i }}</button>
          </div>
        </div>

        <div class="field">
          <label>
            筛选条件(query)
            <button class="btn ghost sm" style="float: right" @click="useCurrentFilter">用当前筛选</button>
            <button class="btn ghost sm" style="float: right; margin-right: 6px" @click="clearAll">清空</button>
          </label>
          <div class="qbox">
            <div class="qrow">
              <span class="k">类型</span>
              <select v-model="(query as any).kind" class="select slim">
                <option value="">全部</option>
                <option v-for="k in KINDS" :key="k" :value="k">{{ KIND_LABEL[k] }}</option>
              </select>
            </div>
            <div class="qrow">
              <span class="k">评分≥</span>
              <input v-model.number="(query as any).ratingMin" type="number" min="0" max="5" class="input slim" placeholder="0" />
              <span class="k">状态</span>
              <input v-model="(query as any).status" class="input slim" placeholder="inbox" />
            </div>
            <div class="qrow">
              <span class="k">关键词</span>
              <input v-model="(query as any).q" class="input slim" placeholder="FTS 全文关键词" />
            </div>
            <div class="qrow">
              <span class="k">短边≥</span>
              <input v-model.number="(query as any).minWidth" type="number" min="0" class="input slim" placeholder="宽" />
              <input v-model.number="(query as any).minHeight" type="number" min="0" class="input slim" placeholder="高" />
            </div>
            <div class="qrow">
              <span class="k">时长ms</span>
              <input v-model.number="(query as any).minDurationMs" type="number" min="0" class="input slim" placeholder="≥" />
              <input v-model.number="(query as any).maxDurationMs" type="number" min="0" class="input slim" placeholder="≤" />
            </div>
            <div class="qrow">
              <span class="k">时间</span>
              <input v-model="(query as any).from" type="date" class="input slim" />
              <input v-model="(query as any).to" type="date" class="input slim" />
            </div>
            <div class="qrow">
              <label class="ck"><input v-model="(query as any).source" type="checkbox" />仅有来源 URL</label>
              <label class="ck"><input v-model="(query as any).trash" type="checkbox" />包含回收站</label>
            </div>
            <p class="hint" style="margin: 0">
              标签用侧栏点选来配置;本表单对应 API 的 <code class="mono">query</code> 字段(去掉 limit/cursor)。
            </p>
          </div>
        </div>

        <div class="summary">
          <span class="section-title" style="margin: 0">条件摘要</span>
          <div class="row wrap">
            <span v-for="(s, i) in summary" :key="i" class="chip">{{ s }}</span>
          </div>
        </div>

        <button v-if="isEdit" class="btn danger sm" style="margin-top: 12px" :disabled="busy" @click="del">删除该智能文件夹</button>
      </div>

      <footer>
        <button class="btn" @click="emit('close')">取消</button>
        <button class="btn primary" :disabled="!name.trim() || busy" @click="save">{{ isEdit ? '保存' : '创建' }}</button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.modal.wide {
  max-width: 620px;
}
.qbox {
  border: 1px solid var(--line);
  border-radius: var(--radius-sm);
  padding: 9px;
  background: var(--bg-1);
}
.qrow {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
  flex-wrap: wrap;
}
.qrow:last-child {
  margin-bottom: 0;
}
.k {
  font-size: var(--fs-sm);
  color: var(--fg-3);
  width: 46px;
  flex: none;
}
.slim {
  width: auto;
  flex: 1;
  min-width: 76px;
}
.ck {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--fs-sm);
  color: var(--fg-1);
  cursor: pointer;
}
.summary {
  margin-top: 12px;
  padding-top: 11px;
  border-top: 1px solid var(--line);
  display: flex;
  flex-direction: column;
  gap: 6px;
}
code {
  background: var(--bg-0);
  padding: 0 3px;
  border-radius: 3px;
}
</style>
