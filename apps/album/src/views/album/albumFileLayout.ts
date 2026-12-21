/**
 * 文件资源模式列表行坐标
 * 职责：文件夹+媒体按行铺绝对坐标，供框选几何命中
 * 适用：AlbumFileBrowser（列表渲染由 vxe-table 负责）
 */

import { sliceVisibleByBounds } from "./virtualPlacementSlice";
import type { AlbumFileFolder } from "./albumFileBrowser";
import type { MediaFile } from "./types";

/** 列表行高；8 的倍数，容纳 40px 小缩略图 */
export const FILE_LIST_ROW_H = 48;
/** 行内小缩略图边长 */
export const FILE_LIST_THUMB = 40;

/** 列表项：文件夹或媒体 */
export type AlbumFileGridItem = { kind: "folder"; key: string; folder: AlbumFileFolder } | { kind: "file"; key: string; file: MediaFile };

export interface AlbumFilePlacement {
  item: AlbumFileGridItem;
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface AlbumFileLayout {
  placements: AlbumFilePlacement[];
  totalHeight: number;
  cols: number;
  cellWidth: number;
  cellHeight: number;
}

/**
 * 文件夹在前、媒体在后，供铺行
 */
export function buildAlbumFileGridItems(folders: AlbumFileFolder[], files: MediaFile[]): AlbumFileGridItem[] {
  const items: AlbumFileGridItem[] = [];
  for (const folder of folders) {
    items.push({ kind: "folder", key: `dir:${folder.relPath}`, folder });
  }
  for (const file of files) {
    items.push({ kind: "file", key: `file:${file.path}`, file });
  }
  return items;
}

/**
 * 全宽列表行绝对坐标
 * @param width 列表可用宽度
 */
export function buildAlbumFileListLayout(items: AlbumFileGridItem[], width: number): AlbumFileLayout {
  const cellWidth = Math.max(0, width);
  const cellHeight = FILE_LIST_ROW_H;
  if (items.length === 0 || cellWidth <= 0) {
    return { placements: [], totalHeight: 0, cols: 1, cellWidth, cellHeight };
  }

  const placements: AlbumFilePlacement[] = items.map((item, i) => ({
    item,
    left: 0,
    top: i * cellHeight,
    width: cellWidth,
    height: cellHeight
  }));

  return {
    placements,
    totalHeight: items.length * cellHeight,
    cols: 1,
    cellWidth,
    cellHeight
  };
}

/**
 * 可视区命中的行（含缓冲）
 */
export function sliceVisibleFilePlacements(placements: AlbumFilePlacement[], scrollY: number, viewportHeight: number, bufferPx: number): AlbumFilePlacement[] {
  return sliceVisibleByBounds(placements, scrollY, viewportHeight, bufferPx);
}

/**
 * 框选命中：媒体加 path；文件夹经 expand 展开为媒体 path
 * @param expandFolder 返回该文件夹含子孙的媒体 path 列表
 */
export function hitTestFilePlacements(
  placements: AlbumFilePlacement[],
  box: { left: number; top: number; width: number; height: number },
  expandFolder: (relPath: string) => string[]
): string[] {
  const boxRight = box.left + box.width;
  const boxBottom = box.top + box.height;
  const hits = new Set<string>();
  for (const item of placements) {
    if (item.left >= boxRight || item.left + item.width <= box.left) continue;
    if (item.top >= boxBottom || item.top + item.height <= box.top) continue;
    if (item.item.kind === "file") {
      hits.add(item.item.file.path);
      continue;
    }
    for (const path of expandFolder(item.item.folder.relPath)) hits.add(path);
  }
  return [...hits];
}
