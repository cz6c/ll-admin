//! 应用级本机配置
//! 职责：开机自启、关闭到托盘
//! 适用：相册 CS（Tauri）应用设置页与关窗/自启

use std::fs;
use std::path::PathBuf;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// 应用级非敏感配置（存 `<appData>/app-settings.json`）
/// @note 历史版本含 AI 接入字段（modelBaseUrl 等），已随功能移除；serde 读取时自动忽略旧字段
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppSettings {
  /// 点关闭时隐藏到托盘而非退出
  pub minimize_to_tray_on_close: bool,
  /// 随系统开机启动
  pub autostart: bool,
}

impl Default for AppSettings {
  fn default() -> Self {
    Self {
      minimize_to_tray_on_close: true,
      autostart: false,
    }
  }
}

fn settings_path(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base.join("app-settings.json"))
}

/// 读取应用设置；文件不存在时返回默认值并落盘
pub fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
  let path = settings_path(app)?;
  if !path.exists() {
    let default = AppSettings::default();
    let _ = save_settings(app, &default);
    return Ok(default);
  }

  let raw = fs::read_to_string(&path).map_err(|e| format!("读取应用设置失败: {e}"))?;
  let settings: AppSettings =
    serde_json::from_str(&raw).map_err(|e| format!("解析应用设置失败: {e}"))?;
  Ok(settings)
}

/// 覆盖写入应用设置
pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
  let path = settings_path(app)?;
  let raw = serde_json::to_string_pretty(settings).map_err(|e| format!("序列化应用设置失败: {e}"))?;
  fs::write(&path, raw).map_err(|e| format!("写入应用设置失败: {e}"))
}

/// 同步开机自启插件状态（失败仅记日志）
fn sync_autostart(app: &AppHandle, want: bool) {
  use tauri_plugin_autostart::ManagerExt;
  let manager = app.autolaunch();
  let enabled = manager.is_enabled().unwrap_or(false);
  if want && !enabled {
    if let Err(e) = manager.enable() {
      log::warn!("enable autostart failed: {e}");
    }
  } else if !want && enabled {
    if let Err(e) = manager.disable() {
      log::warn!("disable autostart failed: {e}");
    }
  }
}

#[tauri::command]
pub async fn app_settings_get(app: AppHandle) -> Result<AppSettings, String> {
  tokio::task::spawn_blocking(move || load_settings(&app))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

#[tauri::command]
pub async fn app_settings_save(app: AppHandle, settings: AppSettings) -> Result<(), String> {
  tokio::task::spawn_blocking(move || {
    save_settings(&app, &settings)?;
    sync_autostart(&app, settings.autostart);
    Ok::<(), String>(())
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}
