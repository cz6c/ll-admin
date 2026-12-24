//! 相册设置读写
//! 职责：主目录 `app.db` 的 `settings.rootDir` 读写
//! 适用：相册根目录的读取与保存

use std::fs;
use std::path::PathBuf;

use tauri::{AppHandle, Manager};

use super::types::AlbumSettings;
use crate::local_store;

/// 相册数据根目录：`<appData>/album`
pub fn album_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  let dir = base.join("album");
  fs::create_dir_all(&dir).map_err(|e| format!("创建相册目录失败: {e}"))?;
  Ok(dir)
}

/// 读取相册设置；尚未保存根目录时返回空串
pub fn load_settings(app: &AppHandle) -> Result<AlbumSettings, String> {
  let conn = local_store::open(app)?;
  let root_dir = local_store::get_setting(&conn, local_store::KEY_ROOT_DIR)?.unwrap_or_default();
  Ok(AlbumSettings { root_dir })
}

/// 覆盖写入相册根目录
pub fn save_settings(app: &AppHandle, settings: &AlbumSettings) -> Result<(), String> {
  let conn = local_store::open(app)?;
  local_store::put_setting(&conn, local_store::KEY_ROOT_DIR, settings.root_dir.trim())
}
