<script setup lang="ts">
/**
 * 标题下操作栏：撤销 / 重做 / 擦除 / 保存
 */
defineProps<{
  canUndo: boolean
  canRedo: boolean
  eraseMode: boolean
}>()

const emit = defineEmits<{
  undo: []
  redo: []
  erase: []
  save: []
}>()
</script>

<template>
  <div class="top-ops">
    <div class="top-ops-left">
      <button type="button" class="hist-btn" :disabled="!canUndo" @click="emit('undo')">
        <i class="i-carbon-undo text-18px" />
      </button>
      <button type="button" class="hist-btn" :disabled="!canRedo" @click="emit('redo')">
        <i class="i-carbon-redo text-18px" />
      </button>
    </div>
    <div class="top-ops-right">
      <button
        type="button"
        class="erase-entry"
        :disabled="eraseMode"
        aria-label="擦除"
        @click="emit('erase')"
      >
        <i class="i-carbon-paint-brush text-18px" />
      </button>
      <button type="button" class="save" @click="emit('save')">保存</button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.top-ops {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  padding: 8px 12px;

  .top-ops-left {
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .hist-btn {
    display: inline-flex;
    gap: 2px;
    align-items: center;
    padding: 4px 6px;
    border: 0;
    background: transparent;
    color: #646566;
    font-size: 13px;
    white-space: nowrap;

    &:disabled {
      opacity: 0.35;
    }
  }

  .top-ops-right {
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .erase-entry {
    display: inline-flex;
    gap: 2px;
    align-items: center;
    padding: 4px 8px;
    border: 0;
    background: transparent;
    color: #646566;
    font-size: 14px;
    white-space: nowrap;

    &:disabled {
      opacity: 0.35;
    }
  }

  .save {
    flex-shrink: 0;
    padding: 4px 8px;
    border: 0;
    background: transparent;
    color: #1989fa;
    font-size: 14px;
    line-height: 1;
  }
}
</style>
