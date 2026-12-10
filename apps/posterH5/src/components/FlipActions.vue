<script setup lang="ts">
/**
 * 图片水平/垂直翻转
 * 适用：翻转弹窗内容区
 */
const emit = defineEmits<{
  flip: [axis: "x" | "y"]
}>()
</script>

<template>
  <div class="action-grid">
    <button type="button" class="action" @click="emit('flip', 'x')">
      <span class="glyph">⇆</span>
      <span>水平翻转</span>
    </button>
    <button type="button" class="action" @click="emit('flip', 'y')">
      <span class="glyph">⇅</span>
      <span>垂直翻转</span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.action-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  gap: 8px;
}

.action {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  padding: 8px 4px;
  border: 0;
  background: transparent;
  color: #323233;
  font-size: 12px;
}

.glyph {
  font-size: 22px;
  line-height: 1;
}
</style>
