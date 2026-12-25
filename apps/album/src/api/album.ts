/**
 * 本地相册 Tauri 命令封装
 * 职责：相册设置读写，以及扫描之外的按需能力（HEVC 播放代理、重复检测等）
 */
import { invokeLogged as invoke } from "@/utils/diag";
import type { DuplicateGroup, MediaFile } from "@/views/album/types";

/** 相册本地设置，存在主目录 `app.db` */
export interface AlbumSettings {
  rootDir: string;
}

/** `album_ensure_playback` 返回：可播路径 + 可选编码分辨率 */
export interface AlbumPlaybackResult {
  path: string;
  width?: number;
  height?: number;
}

/**
 * 确保视频可在 WebView 中播放：HEVC 转 H.264 MP4 缓存，H.264 等直接返回原路径
 * 单独视频会顺带 ffmpeg 探测分辨率并落库
 * @param path 源视频绝对路径
 */
export async function ensureAlbumPlayback(path: string): Promise<AlbumPlaybackResult> {
  return invoke<AlbumPlaybackResult>("album_ensure_playback", { path });
}

/**
 * 查看器邻项提前准备可播放代理（打开灯箱才转码，不在扫描期全库预热）
 * @param paths 源视频或实况 MOV 绝对路径
 */
export async function nudgeAlbumPlayback(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  return invoke<void>("album_nudge_playback", { paths });
}

/**
 * 扫描相册根全量重复组（组内落库优先正本；不删盘）
 */
export async function findAlbumLocalDuplicates(): Promise<DuplicateGroup[]> {
  return invoke<DuplicateGroup[]>("album_find_local_duplicates");
}

/** 重复清理弹窗：可见行 lazy 解析缩略图路径 */
export async function resolveDuplicateThumb(path: string): Promise<string | null> {
  return invoke<string | null>("album_resolve_duplicate_thumb", { path });
}

/**
 * 删除本地媒体：原文件进系统回收站，缩略图等缓存永久删除（不触碰 iCloud sync 注册表）
 */
export async function deleteAlbumLocal(paths: string[]): Promise<number> {
  return invoke<number>("album_delete_local", { paths });
}

/**
 * 编辑结果另存副本（同目录 JPEG，文件名 `{stem}_copy_{ts}.jpg`），入库并生成缩略图
 * @param sourcePath 原图绝对路径
 * @param jpegBytes JPEG 字节
 * @note 擦除 / 高清修复共用，不覆盖原图
 */
export async function saveAlbumCopy(sourcePath: string, jpegBytes: Uint8Array): Promise<MediaFile> {
  return invoke<MediaFile>("album_save_copy", {
    sourcePath,
    jpegBytes: Array.from(jpegBytes)
  });
}

/** 批量修改拍摄时间：可覆盖已有值；可选写 JPEG EXIF；可能改同步风格文件名前缀 */
export interface AlbumSetCaptureAtItem {
  path: string;
  captureAt: string;
}

export interface AlbumSetCaptureAtRequest {
  items: AlbumSetCaptureAtItem[];
  /** 是否写回 JPEG EXIF；默认 false */
  writeExif?: boolean;
}

export interface AlbumPathRename {
  from: string;
  to: string;
}

export interface AlbumSetCaptureAtResult {
  updated: number;
  rejected: number;
  exifWritten: number;
  exifFailed: number;
  /** 因改文件名前缀导致的 path 变更 */
  renames?: AlbumPathRename[];
}

/**
 * 批量修改拍摄时间（覆盖写；同步风格文件名改前缀；EXIF 仅勾选时写）
 */
export function setAlbumCaptureAt(request: AlbumSetCaptureAtRequest): Promise<AlbumSetCaptureAtResult> {
  return invoke<AlbumSetCaptureAtResult>("album_set_capture_at", { request });
}

/**
 * 读取相册设置中的根目录（展示相对路径等）
 * @returns rootDir；未配置为空字符串
 */
export async function getAlbumRootDir(): Promise<string> {
  try {
    const settings = await invoke<AlbumSettings>("album_get_settings");
    return settings.rootDir?.trim() ?? "";
  } catch {
    return "";
  }
}

/** 读取相册本地设置 */
export function getAlbumSettings(): Promise<AlbumSettings> {
  return invoke<AlbumSettings>("album_get_settings");
}

/**
 * 保存相册根目录
 * @note 根路径变化后 Rust 会把下次扫描标成全量 discover
 */
export function saveAlbumSettings(settings: AlbumSettings): Promise<void> {
  return invoke<void>("album_save_settings", { settings });
}

/**
 * 在系统资源管理器中打开相册子目录
 * @param relPath 树节点 key（`.` 为相册根）
 */
export async function openAlbumDir(relPath: string): Promise<void> {
  await invoke("album_open_dir", { relPath });
}

/**
 * 在系统资源管理器中定位并选中文件（须在相册根下）
 * @param path 媒体绝对路径
 */
export async function revealAlbumInExplorer(path: string): Promise<void> {
  await invoke("album_reveal_in_explorer", { path });
}

/** 预览缓存占用；含 HEIC 预览、播放代理和 iCloud 云预览，不含宫格缩略图 */
export interface AlbumPreviewCacheStats {
  bytes: number;
}

/** 读取预览缓存占用 */
export function getAlbumPreviewCacheStats(): Promise<AlbumPreviewCacheStats> {
  return invoke<AlbumPreviewCacheStats>("album_preview_cache_stats");
}

/**
 * 清理预览缓存目录，保留宫格缩略图和相册原件
 * @returns 清理后的占用，正常应为 0
 */
export function clearAlbumPreviewCache(): Promise<AlbumPreviewCacheStats> {
  return invoke<AlbumPreviewCacheStats>("album_clear_preview_cache");
}
