<script setup lang="ts">
/**
 * 内嵌色板（SV 面板 + 色相条 + RGB）
 * 职责：在底栏弹层内选色，避免系统原生取色浮层
 * 适用：背景自定义色、文字颜色
 */
import { computed, ref, watch } from "vue"

const props = withDefaults(
  defineProps<{
    modelValue: string
    /** dark=暗色底栏；light=白底 EditorSheet */
    tone?: "dark" | "light"
  }>(),
  { tone: "dark" }
)

const emit = defineEmits<{
  "update:modelValue": [hex: string]
}>()

const hue = ref(0)
const sat = ref(1)
const val = ref(1)
const rgbR = ref(255)
const rgbG = ref(0)
const rgbB = ref(0)
/** 拖拽 SV / 色相时避免与 RGB 互踢 */
let syncing = false

const svStyle = computed(
  () =>
    `background:
      linear-gradient(to top, #000, transparent),
      linear-gradient(to right, #fff, hsl(${hue.value} 100% 50%))`
)

const hueStyle = computed(
  () =>
    `background: linear-gradient(
      to right,
      #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%
    )`
)

const previewStyle = computed(() => ({ background: props.modelValue || "#000" }))

function clamp(n: number, min: number, max: number) {
  return Math.min(max, Math.max(min, n))
}

function hsvToRgb(h: number, s: number, v: number) {
  const c = v * s
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1))
  const m = v - c
  let r = 0
  let g = 0
  let b = 0
  if (h < 60) [r, g, b] = [c, x, 0]
  else if (h < 120) [r, g, b] = [x, c, 0]
  else if (h < 180) [r, g, b] = [0, c, x]
  else if (h < 240) [r, g, b] = [0, x, c]
  else if (h < 300) [r, g, b] = [x, 0, c]
  else [r, g, b] = [c, 0, x]
  return {
    r: Math.round((r + m) * 255),
    g: Math.round((g + m) * 255),
    b: Math.round((b + m) * 255)
  }
}

function rgbToHex(r: number, g: number, b: number) {
  const to = (n: number) => n.toString(16).padStart(2, "0")
  return `#${to(r)}${to(g)}${to(b)}`
}

function rgbToHsv(r: number, g: number, b: number) {
  const rr = r / 255
  const gg = g / 255
  const bb = b / 255
  const max = Math.max(rr, gg, bb)
  const min = Math.min(rr, gg, bb)
  const d = max - min
  let h = 0
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6
    else if (max === gg) h = (bb - rr) / d + 2
    else h = (rr - gg) / d + 4
    h *= 60
    if (h < 0) h += 360
  }
  const s = max === 0 ? 0 : d / max
  return { h, s, v: max }
}

function parseHex(hex: string) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return null
  const n = Number.parseInt(m[1], 16)
  return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255 }
}

function applyHsv() {
  const { r, g, b } = hsvToRgb(hue.value, sat.value, val.value)
  syncing = true
  rgbR.value = r
  rgbG.value = g
  rgbB.value = b
  emit("update:modelValue", rgbToHex(r, g, b))
  syncing = false
}

function applyFromHex(hex: string) {
  const rgb = parseHex(hex)
  if (!rgb) return
  const hsv = rgbToHsv(rgb.r, rgb.g, rgb.b)
  syncing = true
  hue.value = hsv.h
  sat.value = hsv.s
  val.value = hsv.v
  rgbR.value = rgb.r
  rgbG.value = rgb.g
  rgbB.value = rgb.b
  syncing = false
}

function onSvPointer(ev: PointerEvent) {
  const el = ev.currentTarget as HTMLElement
  const rect = el.getBoundingClientRect()
  const update = (e: PointerEvent) => {
    sat.value = clamp((e.clientX - rect.left) / rect.width, 0, 1)
    val.value = clamp(1 - (e.clientY - rect.top) / rect.height, 0, 1)
    applyHsv()
  }
  update(ev)
  el.setPointerCapture(ev.pointerId)
  const move = (e: PointerEvent) => update(e)
  const up = () => {
    el.releasePointerCapture(ev.pointerId)
    el.removeEventListener("pointermove", move)
    el.removeEventListener("pointerup", up)
  }
  el.addEventListener("pointermove", move)
  el.addEventListener("pointerup", up)
}

function onHueInput(ev: Event) {
  hue.value = Number((ev.target as HTMLInputElement).value)
  applyHsv()
}

function onRgbCommit() {
  if (syncing) return
  const r = clamp(Math.round(rgbR.value) || 0, 0, 255)
  const g = clamp(Math.round(rgbG.value) || 0, 0, 255)
  const b = clamp(Math.round(rgbB.value) || 0, 0, 255)
  rgbR.value = r
  rgbG.value = g
  rgbB.value = b
  const hsv = rgbToHsv(r, g, b)
  hue.value = hsv.h
  sat.value = hsv.s
  val.value = hsv.v
  emit("update:modelValue", rgbToHex(r, g, b))
}

const supportsEyeDropper = typeof window !== "undefined" && "EyeDropper" in window

async function onEyedrop() {
  const EyeDropperCtor = (
    window as unknown as { EyeDropper?: new () => { open: () => Promise<{ sRGBHex: string }> } }
  ).EyeDropper
  if (!EyeDropperCtor) return
  try {
    const result = await new EyeDropperCtor().open()
    const hex = result.sRGBHex
    applyFromHex(hex)
    emit("update:modelValue", hex.startsWith("#") ? hex : `#${hex}`)
  } catch {
    /* 用户取消 */
  }
}

watch(
  () => props.modelValue,
  hex => {
    if (syncing || !hex || hex === "transparent") return
    const cur = rgbToHex(rgbR.value, rgbG.value, rgbB.value)
    if (cur.toLowerCase() === hex.toLowerCase()) return
    applyFromHex(hex)
  },
  { immediate: true }
)
</script>

<template>
  <div class="inline-color" :class="tone">
    <div
      class="sv"
      :style="svStyle"
      @pointerdown.prevent="onSvPointer"
    >
      <span
        class="sv-thumb"
        :style="{ left: `${sat * 100}%`, top: `${(1 - val) * 100}%` }"
      />
    </div>

    <div class="row">
      <button
        v-if="supportsEyeDropper"
        type="button"
        class="eye"
        aria-label="吸取颜色"
        @click="onEyedrop"
      >
        <i class="i-carbon-eyedropper text-18px" />
      </button>
      <span class="preview" :style="previewStyle" />
      <input
        class="hue"
        type="range"
        min="0"
        max="360"
        step="1"
        :value="hue"
        :style="hueStyle"
        @input="onHueInput"
      />
    </div>

    <div class="rgb-row">
      <label>
        <span>R</span>
        <input v-model.number="rgbR" type="number" min="0" max="255" @change="onRgbCommit" />
      </label>
      <label>
        <span>G</span>
        <input v-model.number="rgbG" type="number" min="0" max="255" @change="onRgbCommit" />
      </label>
      <label>
        <span>B</span>
        <input v-model.number="rgbB" type="number" min="0" max="255" @change="onRgbCommit" />
      </label>
    </div>
  </div>
</template>

<style scoped lang="scss">
.inline-color {
  display: flex;
  flex-direction: column;
  gap: 12px;
  color: #f5f5f5;

  &.light {
    color: #323233;

    .eye {
      background: #f2f3f5;
      color: #323233;
    }

    .preview {
      border-color: #dcdee0;
    }

    .rgb-row input {
      border-color: #dcdee0;
      background: #f7f8fa;
      color: #323233;
    }
  }
}

.sv {
  position: relative;
  width: 100%;
  height: 160px;
  border-radius: 8px;
  touch-action: none;
  cursor: crosshair;
}

.sv-thumb {
  position: absolute;
  width: 16px;
  height: 16px;
  border: 2px solid #fff;
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 35%);
  transform: translate(-50%, -50%);
  pointer-events: none;
}

.row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.eye {
  display: inline-flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  border: 0;
  border-radius: 50%;
  background: rgb(255 255 255 / 12%);
  color: #f5f5f5;
}

.preview {
  flex-shrink: 0;
  width: 28px;
  height: 28px;
  border: 2px solid #fff;
  border-radius: 50%;
  box-shadow: 0 0 0 1px rgb(0 0 0 / 25%);
}

.hue {
  flex: 1;
  min-width: 0;
  height: 12px;
  appearance: none;
  border-radius: 999px;
  outline: none;

  &::-webkit-slider-thumb {
    width: 18px;
    height: 18px;
    appearance: none;
    border: 2px solid #fff;
    border-radius: 50%;
    background: transparent;
    box-shadow: 0 0 0 1px rgb(0 0 0 / 30%);
    cursor: pointer;
  }
}

.rgb-row {
  display: flex;
  gap: 8px;

  label {
    display: flex;
    flex: 1;
    gap: 6px;
    align-items: center;
    min-width: 0;
    font-size: 12px;
  }

  input {
    flex: 1;
    min-width: 0;
    padding: 6px 4px;
    border: 1px solid #666;
    border-radius: 6px;
    background: #2f2f2f;
    color: #fff;
    font-size: 13px;
    text-align: center;
  }
}
</style>
