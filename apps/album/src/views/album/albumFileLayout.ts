/**
 * 文件资源模式列表项
 * 职责：文件夹在前、媒体在后组成列表行数据
 * 适用：AlbumFileBrowser（列表渲染由 vxe-grid 负责）
 */

import type { AlbumFileFolder } from "./albumFileBrowser";
import type { MediaFile } from "./types";

/** 列表行高；8 的倍数，容纳 40px 小缩略图 */
export const FILE_LIST_ROW_H = 48;
/** 行内小缩略图边长 */
export const FILE_LIST_THUMB = 40;

/** 列表项：文件夹或媒体 */
export type AlbumFileGridItem = { kind: "folder"; key: string; folder: AlbumFileFolder } | { kind: "file"; key: string; file: MediaFile };

/**
 * 文件夹在前、媒体在后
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
