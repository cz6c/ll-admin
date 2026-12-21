/**
 * vxe-table 框选宿主
 * 职责：定位表体滚动容器；选框从视口坐标换到内容坐标；overlay 对齐宿主
 * 适用：AlbumFileBrowser、iCloud 抽屉列表（表体才是 overflow 节点，表头不参与命中）
 */

import type { CSSProperties } from "vue";
import type { MarqueeBox } from "./useMarqueeDrag";

/** vxe 主表体滚动容器 class；固定列场景取主 wrapper 内节点 */
const VXE_BODY_WRAPPER_SEL = ".vxe-table--main-wrapper .vxe-table--body-wrapper, .vxe-table--body-wrapper";

/**
 * 从表根节点找出可滚动的表体
 * @param root 表格外层宿主或 vxe 根
 */
export function queryVxeTableBodyWrapper(root: HTMLElement | null): HTMLElement | null {
  if (!root) return null;
  return root.querySelector<HTMLElement>(VXE_BODY_WRAPPER_SEL);
}

/**
 * 选框相对滚动容器视口时，加上 scroll 得到内容坐标（placements 按行号铺）
 * @param box 相对 frameEl 的选框
 * @param scrollEl 表体滚动容器
 */
export function offsetMarqueeBoxByScroll(box: MarqueeBox, scrollEl: HTMLElement): MarqueeBox {
  return {
    left: box.left + scrollEl.scrollLeft,
    top: box.top + scrollEl.scrollTop,
    width: box.width,
    height: box.height
  };
}

/**
 * 把相对表体视口的 overlay 样式平移到宿主（宿主含表头）
 * @param style useMarqueeDrag 给出的 frame 坐标
 * @param host 带 position:relative 的外层
 * @param body 表体滚动容器
 */
export function marqueeStyleOnHost(
  style: CSSProperties | Record<string, string> | null,
  host: HTMLElement | null,
  body: HTMLElement | null
): CSSProperties | null {
  if (!style) return null;
  if (!host || !body) return style;
  const hostRect = host.getBoundingClientRect();
  const bodyRect = body.getBoundingClientRect();
  const left = Number.parseFloat(String(style.left ?? "0")) + (bodyRect.left - hostRect.left);
  const top = Number.parseFloat(String(style.top ?? "0")) + (bodyRect.top - hostRect.top);
  return {
    ...style,
    left: `${left}px`,
    top: `${top}px`
  };
}
