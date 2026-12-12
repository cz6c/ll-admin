<script setup lang="ts">
/**
 * 编辑器白底操作弹层
 * 左下角关闭、右下角勾确认；内容即时预览，确认/关闭都回到上一层
 */
defineProps<{
  show: boolean
}>()

const emit = defineEmits<{
  close: []
  confirm: []
}>()
</script>

<template>
  <div v-if="show" class="editor-sheet">
    <div class="sheet-body">
      <slot />
    </div>
    <div class="sheet-foot">
      <button type="button" class="foot-btn" aria-label="关闭" @click="emit('close')">
        <i class="i-carbon-close text-20px" />
      </button>
      <button type="button" class="foot-btn" aria-label="确认" @click="emit('confirm')">
        <i class="i-carbon-checkmark text-20px" />
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.editor-sheet {
  background: #fff;
  border-top: 1px solid #ebedf0;
}

.sheet-body {
  padding: 16px 12px 8px;
}

.sheet-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 16px 12px;
}

.foot-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 36px;
  height: 36px;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: #323233;
}
</style>
