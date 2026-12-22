<!--
  协议缩略图懒挂载（icloudimg）
  职责：进入可视区后再拼协议 URL，避免离屏格子抢占 IO
  适用：icloudSync 宫格缩略图（非本地相册灯箱）
-->
<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, watch } from "vue";
import { icloudProxiedThumbSrc } from "@/api/icloudSync";
import ThumbVisual from "../../components/ThumbVisual.vue";

defineOptions({ name: "ProtocolLazyThumb" });

const props = withDefaults(
  defineProps<{
    /** 协议：目前仅 icloudimg（assetId） */
    protocol?: "icloudimg";
    assetId?: string;
    localPath?: string;
    /** 媒体类型提示 */
    kind?: "image" | "video" | "livephoto";
    ext?: string;
    scrollRoot?: HTMLElement | null;
  }>(),
  {
    protocol: "icloudimg",
    kind: "image"
  }
);

const rootRef = ref<HTMLElement | null>(null);
const show = ref(false);
let observer: IntersectionObserver | null = null;

/** iCloud 预取半屏即可；过大一次打满 sidecar 单飞队列 */
const rootMargin = computed(() => "40px 0px");
/** iCloud 已用 IO 门控，不再叠 CcImage lazy */
const imageLazy = computed(() => false);

const identityKey = computed(() => props.assetId);

/**
 * 可视区后再解析协议 URL；未进入视口返回 undefined 以显示占位
 */
const resolvedSrc = computed(() => {
  if (!show.value) return undefined;
  if (!props.assetId) return undefined;
  return icloudProxiedThumbSrc(props.assetId);
});

function setup() {
  observer?.disconnect();
  observer = null;
  show.value = false;
  if (!identityKey.value || !rootRef.value) return;

  observer = new IntersectionObserver(
    entries => {
      for (const e of entries) {
        if (e.isIntersecting) {
          show.value = true;
          observer?.disconnect();
          observer = null;
          break;
        }
      }
    },
    {
      root: props.scrollRoot ?? null,
      rootMargin: rootMargin.value,
      threshold: 0.01
    }
  );
  observer.observe(rootRef.value);
}

onMounted(() => nextTick(setup));
watch(
  () => [props.protocol, props.assetId, props.localPath, props.scrollRoot] as const,
  () => nextTick(setup)
);
onBeforeUnmount(() => {
  observer?.disconnect();
  observer = null;
});
</script>

<template>
  <div ref="rootRef" class="protocol-lazy">
    <ThumbVisual :src="resolvedSrc" :kind="kind" :ext="ext" :lazy="imageLazy" />
  </div>
</template>

<style scoped lang="scss">
.protocol-lazy {
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: var(--bg-color-secondary);
}
</style>
