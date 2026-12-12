<script setup lang="ts">
/**
 * 背景弹层：海报上传 + 色板
 */
import { ref } from "vue"
import BackgroundPicker from "../shared/BackgroundPicker.vue"
import type { BgPickValue } from "../shared/BackgroundPicker.vue"

const artboardBg = defineModel<BgPickValue | null>("artboardBg", { default: null })

const emit = defineEmits<{
  pick: [value: BgPickValue]
  upload: []
  close: []
  confirm: []
}>()

const pickerRef = ref<{
  backToPresets: () => void
  isCustomMode: boolean
} | null>(null)

function onClose() {
  if (pickerRef.value?.isCustomMode) {
    pickerRef.value.backToPresets()
    return
  }
  emit("close")
}

defineExpose({ pickerRef })
</script>

<template>
  <div class="bg-sheet">
    <BackgroundPicker
      ref="pickerRef"
      v-model="artboardBg"
      @pick="emit('pick', $event)"
      @upload="emit('upload')"
    />
    <div class="bg-sheet-foot">
      <button type="button" class="foot-btn" aria-label="关闭" @click="onClose">
        <i class="i-carbon-close text-20px" />
      </button>
      <button type="button" class="foot-btn" aria-label="确认" @click="emit('confirm')">
        <i class="i-carbon-checkmark text-20px" />
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.bg-sheet {
  background: #fff;
  border-top: 1px solid #ebedf0;
  padding: 16px 12px 8px;
}

.bg-sheet-foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 8px 4px 4px;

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
}
</style>
