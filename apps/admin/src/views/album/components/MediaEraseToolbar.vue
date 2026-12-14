<!--
  灯箱擦除操作栏（顶栏右侧槽）
  职责：笔刷、清空、撤销/重做、开始擦除、保存、取消；单条不拆底栏
  @note 高度/内边距与缩放栏 media-preview-zoom__toolbar、信息栏 viewer-top-toolbar__extra 对齐
-->
<script setup lang="ts">
defineOptions({ name: "MediaEraseToolbar" });

const brushSize = defineModel<number>("brushSize", { required: true });

defineProps<{
  hasBrushStroke: boolean;
  canUndo: boolean;
  canRedo: boolean;
  canSave: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  clear: [];
  undo: [];
  redo: [];
  apply: [];
  save: [];
  cancel: [];
}>();
</script>

<template>
  <div class="erase-toolbar" @click.stop @dblclick.stop>
    <span class="erase-toolbar__label">笔刷</span>
    <a-slider v-model:value="brushSize" :min="8" :max="72" :disabled="busy" class="erase-toolbar__slider" />
    <span class="erase-toolbar__size">{{ brushSize }}</span>
    <a-button type="text" :disabled="busy || !hasBrushStroke" title="清空" aria-label="清空" @click="emit('clear')">
      <template #icon>
        <CcIconifyIcon icon="carbon:reset" width="20" height="20" />
      </template>
    </a-button>
    <a-button type="text" title="撤销" aria-label="撤销" :disabled="busy || !canUndo" @click="emit('undo')">
      <template #icon>
        <CcIconifyIcon icon="andrsrxn:undo" width="20" height="20" />
      </template>
    </a-button>
    <a-button type="text" title="重做" aria-label="重做" :disabled="busy || !canRedo" @click="emit('redo')">
      <template #icon>
        <CcIconifyIcon icon="andrsrxn:redo" width="20" height="20" />
      </template>
    </a-button>
    <a-button type="primary" size="small" :disabled="busy || !hasBrushStroke" :loading="busy" @click="emit('apply')">擦除</a-button>
    <a-divider type="vertical" />
    <a-button type="primary" size="small" :disabled="busy || !canSave" @click="emit('save')">保存</a-button>
    <a-button type="text" size="small" :disabled="busy" @click="emit('cancel')">取消</a-button>
  </div>
</template>

<style scoped lang="scss">
.erase-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  /* 与缩放栏 padding: 2px 4px + 默认按钮高度对齐 */
  min-height: 36px;
  padding: 2px 4px;
  border-radius: 8px;
  background: var(--color-overlay-hover);
  backdrop-filter: blur(6px);
  color: var(--color-text-secondary);
  white-space: nowrap;

  :deep(.ant-btn) {
    color: var(--color-text-secondary);
    &:hover:not(:disabled) {
      color: var(--color-text-light-solid);
      background: var(--color-fill);
    }
    /* 禁用态置灰：原先透明度几乎看不出 */
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: transparent !important;
      border-color: transparent !important;
      opacity: 0.38;
      cursor: not-allowed;
    }
  }

  :deep(.ant-btn-primary) {
    color: var(--color-text-light-solid);
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: var(--color-fill-secondary) !important;
      border-color: transparent !important;
      opacity: 0.45;
    }
  }

  :deep(.ant-btn-default) {
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: transparent !important;
      border-color: var(--color-border-secondary) !important;
      opacity: 0.4;
    }
  }

  :deep(.ant-divider-vertical) {
    height: 1.1em;
    margin: 0 4px;
    border-color: var(--color-border-secondary);
  }
}

.erase-toolbar__label {
  font-size: 13px;
  flex-shrink: 0;
  padding-left: 4px;
}

.erase-toolbar__slider {
  width: 88px;
  margin: 0 8px;
}

.erase-toolbar__size {
  width: 22px;
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}
</style>
