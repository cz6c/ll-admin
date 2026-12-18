<!--
  高清修复前后对比滑块
  职责：左右拖动对比 before / after；不改原图
  适用：灯箱修复预览态
-->
<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from "vue";

defineOptions({ name: "ImageCompareSlider" });

const props = defineProps<{
  beforeSrc: string;
  afterSrc: string;
}>();

const rootRef = ref<HTMLElement | null>(null);
const ratio = ref(0.5);
let dragging = false;

function setRatioFromClientX(clientX: number) {
  const el = rootRef.value;
  if (!el) return;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0) return;
  ratio.value = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
}

function onPointerDown(e: PointerEvent) {
  dragging = true;
  (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
  setRatioFromClientX(e.clientX);
}

function onPointerMove(e: PointerEvent) {
  if (!dragging) return;
  setRatioFromClientX(e.clientX);
}

function onPointerUp(e: PointerEvent) {
  dragging = false;
  try {
    (e.currentTarget as HTMLElement).releasePointerCapture?.(e.pointerId);
  } catch {
    /* ignore */
  }
}

watch(
  () => [props.beforeSrc, props.afterSrc],
  () => {
    ratio.value = 0.5;
  }
);

onBeforeUnmount(() => {
  dragging = false;
});
</script>

<template>
  <div
    ref="rootRef"
    class="compare-slider"
    role="group"
    aria-label="修复前后对比"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerUp"
  >
    <img class="compare-slider__img" :src="afterSrc" alt="修复后" draggable="false" />
    <div
      class="compare-slider__before-layer"
      :style="{ clipPath: `inset(0 ${(1 - ratio) * 100}% 0 0)` }"
    >
      <img class="compare-slider__img" :src="beforeSrc" alt="修复前" draggable="false" />
    </div>
    <div class="compare-slider__handle" :style="{ left: `${ratio * 100}%` }" aria-hidden="true">
      <span class="compare-slider__bar" />
      <span class="compare-slider__knob" />
    </div>
    <div class="compare-slider__labels" aria-hidden="true">
      <span>前</span>
      <span>后</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.compare-slider {
  position: relative;
  display: inline-block;
  max-width: var(--viewer-media-max-w, 100%);
  max-height: var(--viewer-media-max-h, 100%);
  line-height: 0;
  user-select: none;
  touch-action: none;
  cursor: ew-resize;
}

.compare-slider__img {
  display: block;
  max-width: var(--viewer-media-max-w, 100%);
  max-height: var(--viewer-media-max-h, 100%);
  width: auto;
  height: auto;
  object-fit: contain;
  pointer-events: none;
}

.compare-slider__before-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
}

.compare-slider__handle {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 0;
  transform: translateX(-50%);
  z-index: 2;
}

.compare-slider__bar {
  position: absolute;
  top: 0;
  bottom: 0;
  left: 50%;
  width: 2px;
  margin-left: -1px;
  background: rgba(255, 255, 255, 0.9);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.25);
}

.compare-slider__knob {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 28px;
  height: 28px;
  margin: -14px 0 0 -14px;
  border-radius: 50%;
  background: rgba(255, 255, 255, 0.95);
  border: 1px solid rgba(0, 0, 0, 0.2);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.25);
}

.compare-slider__labels {
  position: absolute;
  left: 8px;
  right: 8px;
  bottom: 8px;
  z-index: 3;
  display: flex;
  justify-content: space-between;
  pointer-events: none;
  font-size: 12px;
  color: #fff;
  text-shadow: 0 1px 2px rgba(0, 0, 0, 0.8);
  line-height: 1.2;
}
</style>
