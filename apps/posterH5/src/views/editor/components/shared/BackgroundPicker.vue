<script setup lang="ts">
/**
 * 画布背景色板
 * 职责：预设色 / 透明；自定义色在弹层内嵌 InlineColorPicker（不调系统取色浮层）
 */
import { computed, ref, watch } from "vue"
import InlineColorPicker from "./InlineColorPicker.vue"

export type BgPickValue = string | "transparent"

const props = defineProps<{
  /** 当前选中：色值或 transparent */
  modelValue?: BgPickValue | null
}>()

const emit = defineEmits<{
  "update:modelValue": [value: BgPickValue]
  pick: [value: BgPickValue]
  /** 选择本地海报/底图 */
  upload: []
}>()

/** 预设顺序对齐截图：灰阶/暖色/冷绿蓝/紫粉 */
const PRESET_COLORS = [
  "#000000",
  "#cccccc",
  "#ffffff",
  "#795548",
  "#b61d1c",
  "#dd1010",
  "#ef9a9a",
  "#e65100",
  "#f57c00",
  "#fbbe2e",
  "#feeb3c",
  "#fff59d",
  "#33691e",
  "#00d152",
  "#67fd02",
  "#99ffce",
  "#0d47a1",
  "#2196f3",
  "#90caf9",
  "#311b92",
  "#673ab7",
  "#ce93d8",
  "#880e4f",
  "#e91f62",
  "#911fe9"
] as const

const panel = ref<"presets" | "custom">("presets")
const customHex = ref("#e53935")

const showCustom = computed(() => panel.value === "custom")

watch(
  () => props.modelValue,
  v => {
    if (typeof v === "string" && v !== "transparent" && /^#/i.test(v)) {
      customHex.value = v
    }
  },
  { immediate: true }
)

function isActive(value: BgPickValue) {
  return props.modelValue === value
}

function onPick(value: BgPickValue) {
  panel.value = "presets"
  emit("update:modelValue", value)
  emit("pick", value)
}

function openCustom() {
  panel.value = "custom"
  if (typeof props.modelValue === "string" && props.modelValue !== "transparent") {
    customHex.value = props.modelValue
  }
}

function onCustomHex(hex: string) {
  customHex.value = hex
  emit("update:modelValue", hex)
  emit("pick", hex)
}

function backToPresets() {
  panel.value = "presets"
}

const isCustomMode = computed(() => panel.value === "custom")

defineExpose({ backToPresets, openCustom, isCustomMode })
</script>

<template>
  <div class="bg-picker-root">
    <InlineColorPicker
      v-if="showCustom"
      tone="light"
      :model-value="customHex"
      @update:model-value="onCustomHex"
    />
    <div v-else class="bg-picker">
      <button
        type="button"
        class="swatch poster"
        aria-label="选择海报"
        @click="emit('upload')"
      >
        <i class="i-carbon-image text-18px" />
      </button>
      <button
        type="button"
        class="swatch custom"
        aria-label="自定义颜色"
        @click="openCustom"
      />
      <button
        type="button"
        class="swatch transparent"
        :class="{ active: isActive('transparent') }"
        aria-label="透明背景"
        @click="onPick('transparent')"
      />
      <button
        v-for="color in PRESET_COLORS"
        :key="color"
        type="button"
        class="swatch"
        :class="{ active: isActive(color), light: color === '#ffffff' }"
        :style="{ background: color }"
        :aria-label="color"
        @click="onPick(color)"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.bg-picker-root {
  width: 100%;
}

.bg-picker {
  display: grid;
  grid-template-columns: repeat(7, 1fr);
  gap: 14px 12px;
  justify-items: center;
  padding: 4px 0 0;
}

.swatch {
  position: relative;
  width: 32px;
  height: 32px;
  padding: 0;
  border: 2px solid transparent;
  border-radius: 50%;
  background-clip: padding-box;
  cursor: pointer;

  &.active {
    box-shadow: 0 0 0 2px #1989fa;
  }

  &.light {
    border-color: #dcdee0;
  }

  &.poster {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    border-color: #dcdee0;
    background: #f7f8fa;
    color: #323233;
  }

  &.custom {
    border: 3px solid #fff;
    background:
      conic-gradient(
        from 180deg,
        #ff3b30,
        #ff9500,
        #ffcc00,
        #34c759,
        #007aff,
        #5856d6,
        #af52de,
        #ff3b30
      );
    box-shadow: 0 0 0 1px #dcdee0;
  }

  &.transparent {
    background-color: #fff;
    background-image:
      linear-gradient(45deg, #c8c8c8 25%, transparent 25%),
      linear-gradient(-45deg, #c8c8c8 25%, transparent 25%),
      linear-gradient(45deg, transparent 75%, #c8c8c8 75%),
      linear-gradient(-45deg, transparent 75%, #c8c8c8 75%);
    background-position:
      0 0,
      0 6px,
      6px -6px,
      -6px 0;
    background-size: 12px 12px;
  }
}
</style>
