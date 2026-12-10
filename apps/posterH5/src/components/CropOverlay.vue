<script setup lang="ts">
/**
 * 裁剪框叠加层
 * 素材框（红）+ 裁剪框（蓝，可拖角/边）；无蒙层、无顶部完成（由底栏完成）
 */
import { onBeforeUnmount, ref } from "vue"
import type { CropFrame } from "@/composables/usePosterCanvas"

const props = defineProps<{
  cropFrame: CropFrame | null
  materialFrame: CropFrame | null
}>()

const emit = defineEmits<{
  "update:cropFrame": [frame: CropFrame]
}>()

type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w"

const handles: Handle[] = ["nw", "n", "ne", "e", "se", "s", "sw", "w"]

let resizing: {
  handle: Handle
  startX: number
  startY: number
  origin: CropFrame
} | null = null

const activeHandle = ref<Handle | null>(null)

function onHandleDown(handle: Handle, event: PointerEvent) {
  if (!props.cropFrame) return
  event.preventDefault()
  event.stopPropagation()
  resizing = {
    handle,
    startX: event.clientX,
    startY: event.clientY,
    origin: { ...props.cropFrame }
  }
  activeHandle.value = handle
  ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onHandleMove(event: PointerEvent) {
  if (!resizing || !props.cropFrame) return
  event.preventDefault()
  const dx = event.clientX - resizing.startX
  const dy = event.clientY - resizing.startY
  const o = resizing.origin
  let left = o.left
  let top = o.top
  let width = o.width
  let height = o.height
  const h = resizing.handle

  if (h.includes("e")) width = o.width + dx
  if (h.includes("s")) height = o.height + dy
  if (h.includes("w")) {
    left = o.left + dx
    width = o.width - dx
  }
  if (h.includes("n")) {
    top = o.top + dy
    height = o.height - dy
  }

  if (width < 24) {
    if (h.includes("w")) left = o.left + o.width - 24
    width = 24
  }
  if (height < 24) {
    if (h.includes("n")) top = o.top + o.height - 24
    height = 24
  }

  emit("update:cropFrame", { left, top, width, height })
}

function onHandleUp(event: PointerEvent) {
  if (!resizing) return
  resizing = null
  activeHandle.value = null
  try {
    ;(event.target as HTMLElement).releasePointerCapture?.(event.pointerId)
  } catch {
    // ignore
  }
}

onBeforeUnmount(() => {
  resizing = null
})
</script>

<template>
  <div v-if="cropFrame && materialFrame" class="crop-overlay">
    <div
      class="material-frame"
      :style="{
        left: `${materialFrame.left}px`,
        top: `${materialFrame.top}px`,
        width: `${materialFrame.width}px`,
        height: `${materialFrame.height}px`
      }"
    />

    <div
      class="crop-frame"
      :style="{
        left: `${cropFrame.left}px`,
        top: `${cropFrame.top}px`,
        width: `${cropFrame.width}px`,
        height: `${cropFrame.height}px`
      }"
    >
      <span class="hint">移动图片调整位置</span>
      <i class="grid" />
      <button
        v-for="handle in handles"
        :key="handle"
        type="button"
        class="handle"
        :class="[handle, { active: activeHandle === handle }]"
        :aria-label="`调整${handle}`"
        @pointerdown="onHandleDown(handle, $event)"
        @pointermove="onHandleMove"
        @pointerup="onHandleUp"
        @pointercancel="onHandleUp"
      />
    </div>
  </div>
</template>

<style scoped lang="scss">
.crop-overlay {
  position: absolute;
  inset: 0;
  z-index: 3;
  pointer-events: none;
}

.material-frame {
  position: absolute;
  box-sizing: border-box;
  border: 1.5px solid #ee0a24;
  pointer-events: none;
}

.crop-frame {
  position: absolute;
  box-sizing: border-box;
  border: 2px solid #1989fa;
  pointer-events: none;
}

.hint {
  position: absolute;
  top: -28px;
  right: 0;
  padding: 4px 8px;
  border-radius: 4px;
  background: rgb(0 0 0 / 75%);
  color: #fff;
  font-size: 11px;
  white-space: nowrap;
}

.grid {
  position: absolute;
  inset: 0;
  background:
    linear-gradient(
      to right,
      transparent 32.9%,
      rgb(255 255 255 / 55%) 33%,
      rgb(255 255 255 / 55%) 33.6%,
      transparent 34%
    ),
    linear-gradient(
      to right,
      transparent 65.9%,
      rgb(255 255 255 / 55%) 66%,
      rgb(255 255 255 / 55%) 66.6%,
      transparent 67%
    ),
    linear-gradient(
      to bottom,
      transparent 32.9%,
      rgb(255 255 255 / 55%) 33%,
      rgb(255 255 255 / 55%) 33.6%,
      transparent 34%
    ),
    linear-gradient(
      to bottom,
      transparent 65.9%,
      rgb(255 255 255 / 55%) 66%,
      rgb(255 255 255 / 55%) 66.6%,
      transparent 67%
    );
}

.handle {
  pointer-events: auto;
  position: absolute;
  width: 18px;
  height: 18px;
  padding: 0;
  border: 2px solid #1989fa;
  border-radius: 2px;
  background: #fff;
  transform: translate(-50%, -50%);
  touch-action: none;

  &.nw {
    top: 0;
    left: 0;
    cursor: nwse-resize;
  }
  &.n {
    top: 0;
    left: 50%;
    cursor: ns-resize;
  }
  &.ne {
    top: 0;
    left: 100%;
    cursor: nesw-resize;
  }
  &.e {
    top: 50%;
    left: 100%;
    cursor: ew-resize;
  }
  &.se {
    top: 100%;
    left: 100%;
    cursor: nwse-resize;
  }
  &.s {
    top: 100%;
    left: 50%;
    cursor: ns-resize;
  }
  &.sw {
    top: 100%;
    left: 0;
    cursor: nesw-resize;
  }
  &.w {
    top: 50%;
    left: 0;
    cursor: ew-resize;
  }

  &.active {
    background: #1989fa;
  }
}
</style>
