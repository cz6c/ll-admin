<script setup lang="ts">
/**
 * 微调位移操作（文字/图片共用）
 * 适用：微调弹窗内容区
 */
const emit = defineEmits<{
  nudge: [dx: number, dy: number]
}>()

/** 单次微调像素；太小不明显，太大难对齐 */
const STEP = 2

const items = [
  { key: "left", label: "左移", icon: "arrow-left", dx: -STEP, dy: 0 },
  { key: "up", label: "上移", icon: "arrow-up", dx: 0, dy: -STEP },
  { key: "down", label: "下移", icon: "arrow-down", dx: 0, dy: STEP },
  { key: "right", label: "右移", icon: "arrow-right", dx: STEP, dy: 0 }
]
</script>

<template>
  <div class="action-grid">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="action"
      @click="emit('nudge', item.dx, item.dy)"
    >
      <van-icon :name="item.icon" size="22" />
      <span>{{ item.label }}</span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.action-grid {
  display: grid;
  grid-template-columns: repeat(4, 1fr);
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
</style>
