<script setup lang="ts">
/**
 * 文字排序（列表样式）
 * 适用：排序弹窗；bullet/number/letter 对应截图无序/数字/字母
 */
import type { TextListStyle } from "@/composables/usePosterCanvas"

defineProps<{
  active?: TextListStyle | null
}>()

const emit = defineEmits<{
  pick: [style: TextListStyle]
}>()

const items: Array<{ key: TextListStyle; label: string; sample: string }> = [
  { key: "bullet", label: "无序", sample: "•" },
  { key: "number", label: "有序-数字", sample: "1" },
  { key: "letter", label: "有序-字母", sample: "a" }
]
</script>

<template>
  <div class="action-grid">
    <button
      v-for="item in items"
      :key="item.key"
      type="button"
      class="action"
      :class="{ active: active === item.key }"
      @click="emit('pick', item.key)"
    >
      <span class="sample">{{ item.sample }}</span>
      <span>{{ item.label }}</span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.action-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 8px;
}

.action {
  display: flex;
  flex-direction: column;
  gap: 6px;
  align-items: center;
  padding: 8px 4px;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: #323233;
  font-size: 12px;

  &.active {
    background: #f2f3f5;
    font-weight: 600;
  }
}

.sample {
  width: 28px;
  height: 28px;
  border: 1px solid #dcdee0;
  border-radius: 6px;
  font-size: 14px;
  line-height: 28px;
  text-align: center;
}
</style>
