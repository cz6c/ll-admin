<script setup lang="ts">
/**
 * 文字 / 图片选中后的对象操作栏
 */
import type { EditorToolItem } from "../../editorTypes"

defineProps<{
  tools: EditorToolItem[]
}>()

const emit = defineEmits<{
  copy: []
  tool: [key: string]
}>()
</script>

<template>
  <nav class="tool-bar">
    <button type="button" class="tool" @click="emit('copy')">
      <i class="i-carbon-copy text-18px" />
      <span>复制</span>
    </button>
    <button
      v-for="item in tools"
      :key="item.key"
      type="button"
      class="tool"
      @click="emit('tool', item.key)"
    >
      <i :class="[item.icon, 'text-18px']" />
      <span>{{ item.label }}</span>
    </button>
  </nav>
</template>

<style scoped lang="scss">
@use "../styles/toolBar";
</style>
