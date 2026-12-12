<script setup lang="ts">
/**
 * 画板舞台：Fabric 画布 + 裁剪遮罩 + 擦除笔刷层
 */
import { ref } from "vue"
import CropOverlay from "./shared/CropOverlay.vue"
import type { CropFrame } from "@/composables/usePosterCanvas"

defineProps<{
  stageStyle: Record<string, string>
  workspaceStyle: Record<string, string>
  eraseMode: boolean
  cropFrame: CropFrame | null
  materialFrame: CropFrame | null
}>()

const emit = defineEmits<{
  "update:cropFrame": [frame: CropFrame]
  brushDown: [event: PointerEvent]
  brushMove: [event: PointerEvent]
  brushUp: [event: PointerEvent]
}>()

const stageRef = ref<HTMLElement | null>(null)
const workspaceRef = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const brushCanvasEl = ref<HTMLCanvasElement | null>(null)

defineExpose({ stageRef, workspaceRef, canvasEl, brushCanvasEl })
</script>

<template>
  <div ref="stageRef" class="stage" :style="stageStyle">
    <main ref="workspaceRef" class="workspace" :style="workspaceStyle">
      <canvas ref="canvasEl" class="fabric-canvas" />
      <CropOverlay
        :crop-frame="cropFrame"
        :material-frame="materialFrame"
        @update:crop-frame="emit('update:cropFrame', $event)"
      />
      <canvas
        v-show="eraseMode"
        ref="brushCanvasEl"
        class="brush-canvas"
        @pointerdown="emit('brushDown', $event)"
        @pointermove="emit('brushMove', $event)"
        @pointerup="emit('brushUp', $event)"
        @pointercancel="emit('brushUp', $event)"
      />
    </main>
  </div>
</template>

<style scoped lang="scss">
.stage {
  position: relative;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  min-height: 0;
  /* 与顶栏、底栏均留 8px；底用 padding 给主栏占位 + 间隙 */
  margin: 8px 12px 0;
  padding-bottom: calc(var(--poster-footer-baseline, 0px) + 8px);
  overflow: hidden;
}

.workspace {
  position: relative;
  flex: 1 1 auto;
  width: 100%;
  min-height: 0;
  overflow: hidden;
  background: #e8e8e8;
  border: 1px solid #ebedf0;
  border-radius: 8px;
  will-change: transform;
}

.fabric-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.brush-canvas {
  position: absolute;
  inset: 0;
  z-index: 4;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: crosshair;
}
</style>
