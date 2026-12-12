<script setup lang="ts">
/**
 * 裁剪态底栏：完成 + 提示
 */
const emit = defineEmits<{
  finish: []
}>()
</script>

<template>
  <nav class="tool-bar">
    <button type="button" class="tool" @click="emit('finish')">
      <i class="i-carbon-arrow-left text-18px" />
      <span>完成</span>
    </button>
    <span class="crop-hint">红框=素材 · 蓝框=裁剪（可拖角）</span>
  </nav>
</template>

<style scoped lang="scss">
@use "../styles/toolBar";
</style>
