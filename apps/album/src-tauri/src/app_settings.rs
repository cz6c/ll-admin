//! 应用级本机配置
//! 职责：开机自启、关闭到托盘
//! 适用：相册 CS（Tauri）应用设置页与关窗/自启
//! @note 存在主目录 `app.db` 的 `settings` 键值表

use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use crate::local_store;

/// 应用级非敏感配置
/// @note 历史版本含 AI 接入字段，已随功能移除；旧 JSON 导入时忽略这些字段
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

/// 读取应用设置；缺键时写入默认值
pub fn load_settings(app: &AppHandle) -> Result<AppSettings, String> {
  let conn = local_store::open(app)?;
  let settings = AppSettings {
    minimize_to_tray_on_close: local_store::get_bool_setting(
      &conn,
      local_store::KEY_MINIMIZE_TO_TRAY,
      true,
    )?,
    autostart: local_store::get_bool_setting(&conn, local_store::KEY_AUTOSTART, false)?,
  };
  if local_store::get_setting(&conn, local_store::KEY_MINIMIZE_TO_TRAY)?.is_none() {
    save_settings_row(&conn, &settings)?;
  }
  Ok(settings)
}

/// 覆盖写入应用设置
pub fn save_settings(app: &AppHandle, settings: &AppSettings) -> Result<(), String> {
  let conn = local_store::open(app)?;
  save_settings_row(&conn, settings)
}

fn save_settings_row(conn: &rusqlite::Connection, settings: &AppSettings) -> Result<(), String> {
  local_store::put_bool_setting(
    conn,
    local_store::KEY_MINIMIZE_TO_TRAY,
    settings.minimize_to_tray_on_close,
  )?;
  local_store::put_bool_setting(conn, local_store::KEY_AUTOSTART, settings.autostart)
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
