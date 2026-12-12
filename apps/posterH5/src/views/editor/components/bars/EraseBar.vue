<script setup lang="ts">
/**
 * 擦除态底栏：笔刷、智能提取、开始擦除
 */
const brushSize = defineModel<number>("brushSize", { required: true });

defineProps<{
  hasBrushStroke: boolean;
}>();

const emit = defineEmits<{
  clear: [];
  cancel: [];
  extract: [];
  apply: [];
}>();
</script>

<template>
  <div class="erase-bar">
    <div class="erase-btn">
      <button type="button" class="ai-btn" @click="emit('extract')">
        <span>文字提取</span>
      </button>
      <button type="button" class="erase-apply" :disabled="!hasBrushStroke" @click="emit('apply')">擦除</button>
    </div>
    <div class="erase-row">
      <span class="erase-label">笔刷</span>
      <van-slider v-model="brushSize" :min="8" :max="72" class="erase-slider" />
      <span class="erase-size">{{ brushSize }}</span>
      <button type="button" class="erase-link" @click="emit('clear')">清空</button>
      <button type="button" class="erase-link" @click="emit('cancel')">取消</button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.erase-bar {
  padding: 12px;

  button {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    border: 0;
    background: transparent;
    color: #646566;
    font-size: 12px;

    &:disabled {
      opacity: 0.35;
    }
  }

  .erase-btn {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 12px;
  }

  .ai-btn {
    flex-shrink: 0;
    padding: 5px 8px;
    border-radius: 14px;
    background: #e8f3ff;
    color: #1989fa;
    font-weight: 600;
    white-space: nowrap;
  }

  .erase-apply {
    padding: 5px 10px;
    border-radius: 14px;
    background: #ee0a24;
    color: #fff;
    font-weight: 600;
    white-space: nowrap;

    &:disabled {
      opacity: 0.4;
    }
  }
}

.erase-row {
  display: flex;
  align-items: center;
  gap: 6px;

  .erase-label {
    flex-shrink: 0;
    color: #646566;
    font-size: 12px;
  }

  .erase-slider {
    flex: 1;
    min-width: 0;
  }

  .erase-size {
    width: 28px;
    color: #323233;
    font-size: 12px;
    text-align: right;
  }

  .erase-link {
    color: #646566;
    white-space: nowrap;
  }
}
</style>
