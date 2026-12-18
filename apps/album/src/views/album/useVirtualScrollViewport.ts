/**
 * 相册类绝对坐标虚拟滚动视口
 * 职责：useElementSize + useScroll、clientHeight 兜底、DOM 重挂后 syncViewport
 * 适用：album/index 图库、AlbumFileBrowser、icloudSync 宫格
 */

import { useElementSize, useScroll } from "@vueuse/core";
import type { MaybeRefOrGetter, Ref } from "vue";
import { toValue } from "vue";
import { sliceVisibleByBounds, type VirtualPlacementBounds } from "./virtualPlacementSlice";

export interface UseVirtualScrollViewportOptions {
  /** useScroll 节流（ms） */
  scrollThrottleMs?: number;
  /**
   * placement 条数从 0 变正时滚顶并双 rAF 对齐
   * @note 数据首屏、catalog 结束等场景
   */
  placementCount?: MaybeRefOrGetter<number>;
}

/**
 * 绑定 scroll 容器，产出有效视口尺寸与切片辅助方法
 */
export function useVirtualScrollViewport(scrollRef: Ref<HTMLElement | null>, options: UseVirtualScrollViewportOptions = {}) {
  const { width: measuredWidth, height: measuredHeight } = useElementSize(scrollRef);
  const { y: scrollTop } = useScroll(scrollRef, { throttle: options.scrollThrottleMs ?? 60 });

  /** ResizeObserver 首帧常为 0；布局稳定前用 DOM client 尺寸兜底 */
  const viewportWidth = computed(() => measuredWidth.value || scrollRef.value?.clientWidth || 0);
  const viewportHeight = computed(() => measuredHeight.value || scrollRef.value?.clientHeight || 0);

  function applyScrollTop(next: number) {
    const el = scrollRef.value;
    if (!el) return;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const clamped = Math.min(max, Math.max(0, next));
    el.scrollTop = clamped;
    scrollTop.value = clamped;
  }

  function scrollToTop() {
    applyScrollTop(0);
  }

  /**
   * 重挂/loading 结束后对齐滚动与 useScroll
   * @param resetScroll 默认滚回顶（iCloud 刷新）；图库切回模式可传 false 仅促发重算
   */
  async function syncViewport(opts?: { resetScroll?: boolean }) {
    const resetScroll = opts?.resetScroll ?? true;
    const syncScrollRef = () => {
      const el = scrollRef.value;
      if (!el) return;
      scrollTop.value = el.scrollTop;
    };
    if (resetScroll) scrollToTop();
    await nextTick();
    requestAnimationFrame(() => {
      if (resetScroll) scrollToTop();
      else syncScrollRef();
      requestAnimationFrame(() => {
        if (resetScroll) scrollToTop();
        else syncScrollRef();
      });
    });
  }

  /**
   * 视口高度就绪后再执行（钉底、定位缩略图等）
   * @returns 是否已同步执行
   */
  function whenViewportReady(run: () => void): boolean {
    const tryRun = () => {
      if (viewportHeight.value <= 0) return false;
      run();
      return true;
    };
    if (tryRun()) return true;
    void nextTick(() => {
      if (tryRun()) return;
      requestAnimationFrame(() => {
        tryRun();
      });
    });
    return false;
  }

  function slicePlacements<T extends VirtualPlacementBounds>(placements: readonly T[], bufferPx: number) {
    return sliceVisibleByBounds(placements, scrollTop.value, viewportHeight.value, bufferPx);
  }

  if (options.placementCount !== undefined) {
    watch(
      () => toValue(options.placementCount!),
      (n, prev) => {
        if (n > 0 && (prev ?? 0) === 0) void syncViewport();
      }
    );
  }

  /** 视口从 0 量到有效高时补一次钉底/切片（v-if 重挂图库区） */
  watch(viewportHeight, (h, prev) => {
    if (h > 0 && (prev ?? 0) === 0) {
      scrollTop.value = scrollRef.value?.scrollTop ?? scrollTop.value;
    }
  });

  return {
    measuredWidth,
    measuredHeight,
    viewportWidth,
    viewportHeight,
    scrollTop,
    applyScrollTop,
    scrollToTop,
    syncViewport,
    whenViewportReady,
    slicePlacements
  };
}