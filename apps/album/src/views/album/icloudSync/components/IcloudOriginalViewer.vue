<!--
  iCloud 抽屉原图灯箱
  职责：按需预览当前项原图（本地已下载优先，否则协议拉云端原图）；左右切；不做擦除/修复
  适用：icloudSync/index.vue 列表「查看」
  @note 关闭/切图按钮视觉对齐图库 MediaViewer，不复用擦除与胶片条
-->
<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref, watch } from "vue";
import { icloudProxiedOriginalSrc } from "@/api/icloudSync";
import { cloudListDisplayFilename, type IcloudSyncCloudListRow } from "../icloudSyncCloudList";

defineOptions({ name: "IcloudOriginalViewer" });

const props = defineProps<{
  rows: IcloudSyncCloudListRow[];
  index: number;
}>();

const emit = defineEmits<{
  close: [];
  "update:index": [index: number];
}>();

const loading = ref(true);
const failed = ref(false);

const current = computed(() => props.rows[props.index] ?? null);
const filename = computed(() => (current.value ? cloudListDisplayFilename(current.value) : ""));
const src = computed(() => (current.value ? icloudProxiedOriginalSrc(current.value.assetId) : ""));
const isVideo = computed(() => current.value?.mediaKind === "video");

watch(
  () => [props.index, src.value] as const,
  () => {
    loading.value = true;
    failed.value = false;
  }
);

function close() {
  emit("close");
}

function step(delta: number) {
  const next = props.index + delta;
  if (next < 0 || next >= props.rows.length) return;
  emit("update:index", next);
}

function onKey(event: KeyboardEvent) {
  if (event.key === "Escape") {
    close();
    return;
  }
  if (event.key === "ArrowLeft") step(-1);
  if (event.key === "ArrowRight") step(1);
}

function onMediaReady() {
  loading.value = false;
}

function onMediaError() {
  loading.value = false;
  failed.value = true;
}

onMounted(() => {
  window.addEventListener("keydown", onKey);
});

onUnmounted(() => {
  window.removeEventListener("keydown", onKey);
});
</script>

<template>
  <Teleport to="body">
    <div class="icloud-original-overlay" role="dialog" aria-modal="true" @click.self="close">
      <div class="viewer-top" @click.stop>
        <span class="viewer-name" :title="filename">{{ filename }}</span>
        <span class="viewer-count">{{ index + 1 }} / {{ rows.length }}</span>
        <a-button class="viewer-close" shape="circle" type="text" title="关闭 (Esc)" aria-label="关闭" @click="close">
          <template #icon>
            <CcIconifyIcon icon="ant-design:close-outlined" width="20" height="20" />
          </template>
        </a-button>
      </div>
      <a-button
        class="viewer-nav is-prev"
        shape="circle"
        type="text"
        title="上一张"
        aria-label="上一张"
        :disabled="index <= 0"
        :class="{ 'is-disabled': index <= 0 }"
        @click.stop="step(-1)"
      >
        <template #icon>
          <CcIconifyIcon icon="ant-design:left-outlined" width="20" height="20" />
        </template>
      </a-button>
      <div class="viewer-stage">
        <a-spin v-if="loading" />
        <p v-else-if="failed" class="viewer-error">无法加载原图</p>
        <video
          v-if="isVideo && src"
          class="viewer-media"
          :class="{ 'is-hidden': loading || failed }"
          :src="src"
          controls
          autoplay
          @loadeddata="onMediaReady"
          @error="onMediaError"
        />
        <img v-else-if="src" class="viewer-media" :class="{ 'is-hidden': loading || failed }" :src="src" alt="" @load="onMediaReady" @error="onMediaError" />
      </div>
      <a-button
        class="viewer-nav is-next"
        shape="circle"
        type="text"
        title="下一张"
        aria-label="下一张"
        :disabled="index >= rows.length - 1"
        :class="{ 'is-disabled': index >= rows.length - 1 }"
        @click.stop="step(1)"
      >
        <template #icon>
          <CcIconifyIcon icon="ant-design:right-outlined" width="20" height="20" />
        </template>
      </a-button>
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.icloud-original-overlay {
  position: fixed;
  top: var(--cs-shell-bar-height, 0px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 1500;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-spotlight);
}

.viewer-top {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 52px;
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 0 64px 0 16px;
  color: var(--color-text-light-solid);
}

.viewer-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.viewer-count {
  font-size: 12px;
  opacity: 0.75;
}

/* 与图库灯箱关闭钮同款：右上 36 圆钮 + overlay 底 */
.viewer-close {
  position: absolute;
  top: 8px;
  right: 16px;
  width: 36px;
  height: 36px;
  background: var(--color-overlay-hover);
  color: var(--color-text-secondary);

  &:hover {
    background: var(--color-fill);
    color: var(--color-text-light-solid);
  }
}

.viewer-stage {
  max-width: calc(100vw - 96px);
  max-height: calc(100vh - var(--cs-shell-bar-height, 0px) - 80px);
  display: flex;
  align-items: center;
  justify-content: center;
}

.viewer-media {
  max-width: calc(100vw - 96px);
  max-height: calc(100vh - var(--cs-shell-bar-height, 0px) - 80px);
  object-fit: contain;
}

.viewer-media.is-hidden {
  position: absolute;
  width: 0;
  height: 0;
  opacity: 0;
}

.viewer-error {
  margin: 0;
  color: var(--color-text-light-solid);
}

/* 与图库胶片条两侧导航同款：40 圆钮、图标、禁用隐藏 */
.viewer-nav {
  position: absolute;
  top: 50%;
  transform: translateY(-50%);
  width: 40px;
  height: 40px;
  background: var(--color-overlay-hover);
  color: var(--color-text-secondary);

  &:hover:not(:disabled) {
    background: var(--color-fill);
    color: var(--color-text-light-solid);
  }

  &.is-disabled,
  &:disabled {
    opacity: 0;
    pointer-events: none;
  }

  &.is-prev {
    left: 16px;
  }

  &.is-next {
    right: 16px;
  }
}
</style>
