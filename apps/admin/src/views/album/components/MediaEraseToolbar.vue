<!--
  灯箱擦除操作栏（顶栏右侧槽）
  职责：抓手平移、撤销/重做结果、保存、退出擦除；套索松手即擦
  @note 高度/内边距与缩放栏 media-preview-zoom__toolbar、信息栏 viewer-top-toolbar__extra 对齐
-->
<script setup lang="ts">
defineOptions({ name: "MediaEraseToolbar" });

const panTool = defineModel<boolean>("panTool", { default: false });

defineProps<{
  canUndo: boolean;
  canRedo: boolean;
  canSave: boolean;
  busy: boolean;
}>();

const emit = defineEmits<{
  undo: [];
  redo: [];
  save: [];
  cancel: [];
}>();

function togglePan() {
  panTool.value = !panTool.value;
}
</script>

<template>
  <div class="erase-toolbar" @click.stop @dblclick.stop>
    <a-button
      type="text"
      class="erase-toolbar__icon erase-toolbar__pan"
      :class="{ 'is-active': panTool }"
      :disabled="busy"
      :title="panTool ? '退出拖动' : '拖动平移'"
      :aria-label="panTool ? '退出拖动' : '拖动平移'"
      :aria-pressed="panTool"
      @click="togglePan"
    >
      <template #icon>
        <CcIconifyIcon icon="akar-icons:hand" width="20" height="20" />
      </template>
    </a-button>
    <a-button
      type="text"
      class="erase-toolbar__icon"
      title="撤销"
      aria-label="撤销"
      :disabled="busy || !canUndo"
      @click="emit('undo')"
    >
      <template #icon>
        <CcIconifyIcon icon="andrsrxn:undo" width="20" height="20" />
      </template>
    </a-button>
    <a-button
      type="text"
      class="erase-toolbar__icon"
      title="重做"
      aria-label="重做"
      :disabled="busy || !canRedo"
      @click="emit('redo')"
    >
      <template #icon>
        <CcIconifyIcon icon="andrsrxn:redo" width="20" height="20" />
      </template>
    </a-button>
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
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: transparent !important;
      border-color: transparent !important;
      opacity: 0.35;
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
      opacity: 0.35;
    }
  }

  :deep(.ant-divider-vertical) {
    height: 1.1em;
    margin: 0 4px;
    border-color: var(--color-border-secondary);
  }
}

/**
 * 抓手 / 撤销 / 重做：单独关 hover，避免与抓手选中态冲突
 * 不波及保存、取消
 */
.erase-toolbar__icon {
  &:hover:not(:disabled),
  &:focus:not(:disabled) {
    color: var(--color-text-secondary) !important;
    background: transparent !important;
  }

  &.is-active:not(:disabled) {
    color: var(--color-text-light-solid);
    background: var(--color-fill);

    &:hover,
    &:focus {
      color: var(--color-text-light-solid) !important;
      background: var(--color-fill) !important;
    }
  }
}
</style>
