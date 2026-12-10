<script setup lang="ts">
/**
 * 图层顺序操作（文字/图片共用）
 * 适用：图层弹窗内容区
 */
const emit = defineEmits<{
  action: [key: "front" | "forward" | "backward" | "back"]
}>()

const items = [
  { key: "front" as const, label: "置顶层", icon: "back-top" },
  { key: "forward" as const, label: "向上一层", icon: "arrow-up" },
  { key: "backward" as const, label: "向下一层", icon: "arrow-down" },
  { key: "back" as const, label: "置底层", icon: "down" }
]
</script>

<template>
  <div class="action-grid">
    <button v-for="item in items" :key="item.key" type="button" class="action" @click="emit('action', item.key)">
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
