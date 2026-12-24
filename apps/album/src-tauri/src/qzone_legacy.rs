//! QQ 空间遗留扫描钩子
//! 职责：识别已下载到 `{albumRoot}/QzoneSync` 的文件图库身份，并收容异物
//! 完整同步实现已存档于本地 git 标签 `archive/qzone-sync`，本模块不含登录/下载/协议

use std::path::{Path, PathBuf};

use tauri::AppHandle;

pub use crate::sync_common::naming::is_sync_asset_filename;

/// 读取相册根目录（主目录 `app.db`）
fn load_album_root_dir(app: &AppHandle) -> Result<String, String> {
  Ok(crate::album::settings::load_settings(app)?.root_dir)
}

/// 落盘目录：`{albumRoot}/QzoneSync`；相册根未配置时返回 None
fn resolve_output_dir(app: &AppHandle) -> Result<Option<PathBuf>, String> {
  let root_dir = load_album_root_dir(app)?;
  if root_dir.trim().is_empty() {
    return Ok(None);
  }
  Ok(Some(Path::new(root_dir.trim()).join("QzoneSync")))
}

/// 供扫描器判定 QQ 空间输出目录
pub(crate) fn resolve_sync_output_dir(app: &AppHandle) -> Option<PathBuf> {
  resolve_output_dir(app).ok().flatten()
}

/// 改拍摄时间改名后：QQ 同步状态库已随功能存档移除，此处为空操作
pub fn remap_dest_paths(_app: &AppHandle, _renames: &[(String, String)]) {}
