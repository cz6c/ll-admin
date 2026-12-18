/**
 * 绝对坐标宫格可视区切片
 * 职责：按 scrollY + 视口高 + 缓冲带过滤带 top/height 的 placement
 * 适用：相册按日宫格、文件模式宫格、iCloud/QQ 云同步抽屉宫格
 */

export interface VirtualPlacementBounds {
  top: number;
  height: number;
}

export interface SliceVisibleBoundsOptions {
  /**
   * 视口高尚未量到（0）时是否返回空
   * @note 为 false 时仍按 buffer 估算首屏，一般与 clientHeight 兜底联用时应保持 true
   */
  emptyWhenNoViewport?: boolean;
}

/**
 * 可视区命中项（含上下缓冲）
 */
export function sliceVisibleByBounds<T extends VirtualPlacementBounds>(
  items: readonly T[],
  scrollY: number,
  viewportHeight: number,
  bufferPx: number,
  options?: SliceVisibleBoundsOptions
): T[] {
  if (items.length === 0) return [];
  const emptyWhenNoViewport = options?.emptyWhenNoViewport ?? true;
  if (emptyWhenNoViewport && viewportHeight <= 0) return [];

  const top = Math.max(0, scrollY - bufferPx);
  const bottom = scrollY + viewportHeight + bufferPx;
  return items.filter(item => {
    const itemBottom = item.top + item.height;
    return item.top < bottom && itemBottom > top;
  });
}