<script setup lang="ts">
import { toast } from '@/stores/toast'
const list = toast.items
</script>

<template>
  <div class="toasts">
    <TransitionGroup name="toast">
      <div v-for="t in list" :key="t.id" class="toast" :class="t.kind" @click="toast.dismiss(t.id)">
        <span class="ico">{{ t.kind === 'error' ? '✕' : t.kind === 'success' ? '✓' : 'i' }}</span>
        <span class="txt">{{ t.text }}</span>
      </div>
    </TransitionGroup>
  </div>
</template>

<style scoped>
.toasts {
  position: fixed;
  right: 16px;
  bottom: 16px;
  z-index: 500;
  display: flex;
  flex-direction: column;
  gap: 7px;
  max-width: 380px;
}
.toast {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 12px;
  border-radius: var(--radius);
  background: var(--bg-2);
  border: 1px solid var(--line);
  box-shadow: var(--shadow);
  font-size: var(--fs-md);
  cursor: pointer;
}
.ico {
  width: 16px;
  height: 16px;
  border-radius: 50%;
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 10px;
  margin-top: 2px;
  background: var(--fg-3);
  color: var(--bg-0);
}
.toast.error {
  border-color: rgba(239, 68, 68, 0.45);
}
.toast.error .ico {
  background: var(--err);
  color: #fff;
}
.toast.success {
  border-color: rgba(34, 197, 94, 0.4);
}
.toast.success .ico {
  background: var(--ok);
  color: #06210f;
}
.txt {
  word-break: break-word;
}
.toast-enter-active,
.toast-leave-active {
  transition: all 0.2s ease;
}
.toast-enter-from,
.toast-leave-to {
  opacity: 0;
  transform: translateX(24px);
}
</style>
