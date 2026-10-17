<script setup lang="ts">
import { ref, watch } from 'vue'

const props = withDefaults(defineProps<{ modelValue: number; readonly?: boolean; size?: 'sm' | 'md' }>(), {
  readonly: false,
  size: 'md',
})
const emit = defineEmits<{ (e: 'update:modelValue', v: number): void; (e: 'change', v: number): void }>()

const hover = ref(0)

function pick(v: number) {
  if (props.readonly) return
  const next = props.modelValue === v ? 0 : v
  emit('update:modelValue', next)
  emit('change', next)
}

watch(hover, () => {})
</script>

<template>
  <div class="rating" :class="[`sz-${size}`, { readonly }]" @mouseleave="hover = 0">
    <button
      v-for="i in 5"
      :key="i"
      type="button"
      class="star"
      :class="{ on: i <= (hover || modelValue) }"
      :aria-label="`${i} 星`"
      @mouseenter="!readonly && (hover = i)"
      @click="pick(i)"
    >
      {{ i <= (hover || modelValue) ? '★' : '☆' }}
    </button>
    <span v-if="readonly" class="txt">{{ modelValue || '—' }}</span>
  </div>
</template>

<style scoped>
.rating {
  display: inline-flex;
  align-items: center;
  gap: 1px;
}
.star {
  background: none;
  border: none;
  padding: 0 1px;
  cursor: pointer;
  color: var(--fg-3);
  line-height: 1;
  font-size: 14px;
  transition: color 0.1s, transform 0.1s;
}
.sz-sm .star {
  font-size: 11px;
}
.star.on {
  color: #f5b83d;
}
.star:hover:not(:disabled) {
  transform: scale(1.15);
}
.readonly .star {
  cursor: default;
}
.readonly .star:hover {
  transform: none;
}
.txt {
  margin-left: 4px;
  font-size: var(--fs-xs);
  color: var(--fg-3);
}
</style>
