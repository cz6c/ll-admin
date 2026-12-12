<script setup lang="ts">
/**
 * 主底栏工具：换模板 / 文字 / 图片 / 背景
 */
import { MAIN_TOOLS } from "../../editorTypes"

const emit = defineEmits<{
  tool: [key: string]
}>()
</script>

<template>
  <nav class="tool-bar">
    <button
      v-for="item in MAIN_TOOLS"
      :key="item.key"
      type="button"
      class="tool"
      @click="emit('tool', item.key)"
    >
      <i :class="[item.icon, 'text-20px']" />
      <span>{{ item.label }}</span>
    </button>
  </nav>
</template>

<style scoped lang="scss">
@use "../styles/toolBar";
</style>
