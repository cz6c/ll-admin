//! 相册磁盘缓存目录
//! 职责：主目录下拆分缩略图与预览缓存
//! 适用：扫描出图、播放代理、设置页预览缓存统计/清理
//!
//! 布局：
//! - `<appData>/thumbs/` 宫格 WebP
//! - `<appData>/previewCache/` HEIC 全尺寸 JPEG、播放代理、iCloud 云预览
//! 旧混放目录与 iCloud media-cache 的搬家不在进程内做，见 `scripts/migrateCacheLayout.py`

use std::path::{Path, PathBuf};

/// 宫格缩略图目录：`<appData>/thumbs`
pub fn thumbs_dir(app_data: &Path) -> PathBuf {
  app_data.join("thumbs")
}

/// 预览缓存目录：`<appData>/previewCache`（整夹统计/清理）
pub fn preview_cache_dir(app_data: &Path) -> PathBuf {
  app_data.join("previewCache")
}

/// 由 `<appData>/album` 反推主目录
/// @note 扫描链路只拿得到 album 目录；主目录与 `app.db` 同级
pub fn app_data_from_album_dir(album_data_dir: &Path) -> &Path {
  album_data_dir.parent().unwrap_or(album_data_dir)
}

/// 相册派生预览文件名（HEIC JPEG / 播放代理）
pub fn is_album_preview_name(name: &str) -> bool {
  let lower = name.to_ascii_lowercase();
  lower.ends_with("_full.jpg")
    || lower.ends_with("_full.jpg.partial")
    || lower.ends_with("_play.mp4")
    || lower.ends_with("_play.mp4.partial")
}

/// 统计目录内全部文件字节；目录不存在视为 0
pub fn dir_bytes(dir: &Path) -> u64 {
  let Ok(entries) = std::fs::read_dir(dir) else {
    return 0;
  };
  let mut total = 0u64;
  for entry in entries.flatten() {
    let path = entry.path();
    if path.is_file() {
      total = total.saturating_add(std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0));
    }
  }
  total
}

/// 清空预览缓存目录内文件，保留目录本身
pub fn clear_preview_cache_dir(dir: &Path) -> Result<u64, String> {
  let Ok(entries) = std::fs::read_dir(dir) else {
    return Ok(0);
  };
  let mut removed = 0u64;
  for entry in entries.flatten() {
    let path = entry.path();
    if !path.is_file() {
      continue;
    }
    let size = std::fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    std::fs::remove_file(&path)
      .map_err(|e| format!("删除预览缓存失败 {}: {e}", path.display()))?;
    removed = removed.saturating_add(size);
  }
  Ok(removed)
}
