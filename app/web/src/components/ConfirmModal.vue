<script setup lang="ts">
withDefaults(defineProps<{ message: string; title?: string }>(), { title: '请确认' })
const emit = defineEmits<{ (e: 'close'): void }>()
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal">
      <header>
        <span>{{ title }}</span>
        <button class="btn ghost sm" @click="emit('close')">✕</button>
      </header>
      <div class="body">
        <p style="margin: 0; white-space: pre-wrap">{{ message }}</p>
        <slot />
      </div>
      <footer>
        <slot name="footer">
          <button class="btn" @click="emit('close')">取消</button>
          <button class="btn primary" @click="emit('close')">确定</button>
        </slot>
      </footer>
    </div>
  </div>
</template>

<style scoped>
p {
  line-height: 1.65;
}
</style>
