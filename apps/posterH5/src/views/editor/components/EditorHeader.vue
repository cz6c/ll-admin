<script setup lang="ts">
/**
 * 编辑器标题栏：关闭 + 标题
 */
defineProps<{
  title: string
}>()

const emit = defineEmits<{
  close: []
}>()
</script>

<template>
  <header class="editor-header">
    <button type="button" class="ghost" aria-label="关闭" @click="emit('close')">
      <i class="i-carbon-close text-18px" />
    </button>
    <h1>{{ title }}</h1>
    <span class="header-spacer" aria-hidden="true" />
  </header>
</template>

<style scoped lang="scss">
.editor-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  height: var(--poster-header-h);
  padding: 0 12px;
  background: #fff;
  border-bottom: 1px solid #ebedf0;

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }

  .ghost {
    border: 0;
    background: transparent;
    font-size: 15px;
  }

  .header-spacer {
    width: 24px;
    height: 1px;
  }
}
</style>
