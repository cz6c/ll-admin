//! 桌面同步进度悬浮窗
//! 职责：下载 / 删云开始时在桌面右下角显示独立小窗；进行中点击只唤起主窗，完成后点击才隐藏
//! 适用：云相册备份助手主进程；未激活时不创建

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};
use tauri::menu::{Menu, MenuItem};
use tauri::{AppHandle, Emitter, Manager, PhysicalPosition, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::icloud_sync::queue::IcloudSyncJobStatusResult;
use crate::icloud_sync::types::{JobStatus, TaskType};
use crate::license;

pub const FLOAT_LABEL: &str = "sync-float";
const FLOAT_SIZE: f64 = 88.0;
const POS_FILE: &str = "sync-float-pos.json";
const MENU_OPEN_ICLOUD: &str = "sync_float_open_icloud";
const MENU_HIDE: &str = "sync_float_hide";

#[derive(Debug, Clone, PartialEq, Eq)]
enum FloatTaskKey {
  Sync { job_id: i64 },
  CloudDelete { gen: u64 },
}

/// 位置一律按物理像素保存与恢复（outer_position 为物理像素）
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct FloatPos {
  x: i32,
  y: i32,
}

static DISMISSED: Mutex<Option<FloatTaskKey>> = Mutex::new(None);
static ACTIVE: Mutex<Option<FloatTaskKey>> = Mutex::new(None);
static DELETE_GEN: AtomicU64 = AtomicU64::new(1);
/// 当前任务是否已结束。进行中点击进度球只恢复主窗，结束后再点才隐藏。
static TASK_FINISHED: AtomicBool = AtomicBool::new(false);

fn set_task_finished(finished: bool) {
  TASK_FINISHED.store(finished, Ordering::SeqCst);
}

fn is_task_finished() -> bool {
  TASK_FINISHED.load(Ordering::SeqCst)
}

fn pos_path(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base.join(POS_FILE))
}

fn load_pos(app: &AppHandle) -> Option<FloatPos> {
  let path = pos_path(app).ok()?;
  let raw = fs::read_to_string(path).ok()?;
  serde_json::from_str(&raw).ok()
}

fn save_pos(app: &AppHandle, pos: FloatPos) {
  if let Ok(path) = pos_path(app) {
    if let Ok(raw) = serde_json::to_string(&pos) {
      let _ = fs::write(path, raw);
    }
  }
}

/// 主窗所在显示器工作区（不含任务栏）右下角，物理像素
fn default_bottom_right(app: &AppHandle) -> FloatPos {
  let fallback = FloatPos { x: 40, y: 40 };
  let Some(main) = app.get_webview_window("main") else {
    return fallback;
  };
  let Ok(Some(monitor)) = main.current_monitor() else {
    return fallback;
  };
  let area = monitor.work_area();
  let scale = monitor.scale_factor();
  let margin = (24.0 * scale) as i32;
  let size = (FLOAT_SIZE * scale) as i32;
  FloatPos {
    x: area.position.x + area.size.width as i32 - size - margin,
    y: area.position.y + area.size.height as i32 - size - margin,
  }
}

fn float_url(app: &AppHandle) -> WebviewUrl {
  #[cfg(debug_assertions)]
  {
    if let Some(mut url) = app.config().build.dev_url.clone() {
      url.set_fragment(Some("/sync-float"));
      return WebviewUrl::External(url);
    }
  }
  let _ = app;
  WebviewUrl::App("index.html#/sync-float".into())
}

fn active_key() -> Option<FloatTaskKey> {
  ACTIVE.lock().ok().and_then(|g| g.clone())
}

fn is_dismissed(key: &FloatTaskKey) -> bool {
  DISMISSED
    .lock()
    .ok()
    .and_then(|g| g.clone())
    .map(|d| d == *key)
    .unwrap_or(false)
}

fn set_active(key: FloatTaskKey) {
  if let Ok(mut g) = ACTIVE.lock() {
    *g = Some(key);
  }
}

/// 任务状态变更时：Sync 的下载/暂停/完成/失败显示悬浮球；Catalog 忽略
pub fn on_job_status(app: &AppHandle, payload: &IcloudSyncJobStatusResult) {
  if payload.task_type != TaskType::Sync {
    return;
  }
  match payload.status {
    JobStatus::Running
    | JobStatus::Pending
    | JobStatus::PausedSession
    | JobStatus::PausedUser
    | JobStatus::Done
    | JobStatus::Failed => {
      let key = FloatTaskKey::Sync {
        job_id: payload.job_id,
      };
      // 仅 done 视为完成；失败/暂停仍算未完成，点击进度球不能把球收掉
      set_task_finished(payload.status == JobStatus::Done);
      let _ = show_for(app, key);
    }
    JobStatus::Cataloging => {}
  }
}

/// 删云开始
pub fn on_cloud_delete_start(app: &AppHandle) -> u64 {
  let gen = DELETE_GEN.fetch_add(1, Ordering::SeqCst);
  let key = FloatTaskKey::CloudDelete { gen };
  set_task_finished(false);
  let _ = show_for(app, key);
  gen
}

/// 删云结束：保持窗口，由前端根据最后一次进度展示结果；本次删云已被用户隐藏则不再显示
pub fn on_cloud_delete_finished(app: &AppHandle, _failed: u32) {
  if let Some(key @ FloatTaskKey::CloudDelete { .. }) = active_key() {
    set_task_finished(true);
    let _ = show_for(app, key);
  }
}

fn show_for(app: &AppHandle, key: FloatTaskKey) -> Result<(), String> {
  if !license::is_activated_for_float(app) {
    return Ok(());
  }
  if is_dismissed(&key) {
    return Ok(());
  }
  set_active(key);

  if let Some(existing) = app.get_webview_window(FLOAT_LABEL) {
    let _ = existing.show();
    return Ok(());
  }

  let pos = load_pos(app).unwrap_or_else(|| default_bottom_right(app));
  let builder = WebviewWindowBuilder::new(app, FLOAT_LABEL, float_url(app))
    .title("同步进度")
    .inner_size(FLOAT_SIZE, FLOAT_SIZE)
    .decorations(false)
    .transparent(true)
    .always_on_top(true)
    .skip_taskbar(true)
    .resizable(false)
    .focused(false)
    .visible(false)
    .shadow(false);

  match builder.build() {
    Ok(win) => {
      // builder.position 是逻辑坐标，这里统一用物理像素定位后再显示，避免缩放非 100% 时偏移
      let _ = win.set_position(PhysicalPosition::new(pos.x, pos.y));
      let _ = win.set_always_on_top(true);
      let _ = win.set_ignore_cursor_events(false);
      win.on_menu_event(|window, event| match event.id().as_ref() {
        MENU_OPEN_ICLOUD => open_icloud_from_float(window.app_handle()),
        MENU_HIDE => {
          let _ = hide_float(window.app_handle());
        }
        _ => {}
      });
      let _ = win.show();
      Ok(())
    }
    Err(e) => {
      log::warn!("sync-float create: {e}");
      Err(e.to_string())
    }
  }
}

fn persist_current_pos(app: &AppHandle, win: &WebviewWindow) {
  if let Ok(p) = win.outer_position() {
    save_pos(app, FloatPos { x: p.x, y: p.y });
  }
}

/// 悬浮窗移动后记住位置（系统拖动结束时页面可能收不到 pointerup）
pub fn on_float_moved(app: &AppHandle) {
  if let Some(win) = app.get_webview_window(FLOAT_LABEL) {
    if win.is_visible().unwrap_or(false) {
      persist_current_pos(app, &win);
    }
  }
}

fn hide_float(app: &AppHandle) -> Result<(), String> {
  if let Ok(mut dismissed) = DISMISSED.lock() {
    *dismissed = active_key();
  }
  if let Some(win) = app.get_webview_window(FLOAT_LABEL) {
    persist_current_pos(app, &win);
    let _ = win.hide();
  }
  Ok(())
}

fn focus_main(app: &AppHandle) {
  if let Some(w) = app.get_webview_window("main") {
    let _ = w.show();
    let _ = w.unminimize();
    let _ = w.set_focus();
  }
}

/// 点击进度球：恢复主窗并打开 iCloud 页。
/// 下载/删云未完成时保留进度球，避免用户回到主窗后看不到后台进度。
fn open_icloud_from_float(app: &AppHandle) {
  focus_main(app);
  let _ = app.emit_to("main", "app:navigate", "icloud");
  if is_task_finished() {
    let _ = hide_float(app);
  }
}

/// 隐藏悬浮球（仅对当前任务生效；新任务会再次显示）
#[tauri::command]
pub fn sync_float_hide(app: AppHandle) -> Result<(), String> {
  hide_float(&app)
}

/// 进度球点击 / 右键「打开 iCloud」：唤起主窗；仅任务完成后隐藏进度球
#[tauri::command]
pub fn sync_float_open_icloud(app: AppHandle) -> Result<(), String> {
  open_icloud_from_float(&app);
  Ok(())
}

/// 把主窗口从托盘 / 最小化恢复到前台
#[tauri::command]
pub fn sync_float_focus_main(app: AppHandle) -> Result<(), String> {
  focus_main(&app);
  Ok(())
}

/// 前端在拖拽结束后调用，记住位置
#[tauri::command]
pub fn sync_float_save_position(app: AppHandle) -> Result<(), String> {
  if let Some(win) = app.get_webview_window(FLOAT_LABEL) {
    persist_current_pos(&app, &win);
  }
  Ok(())
}

/// 右键：弹出系统原生菜单，不受 88×88 窗口裁剪
#[tauri::command]
pub fn sync_float_popup_menu(app: AppHandle) -> Result<(), String> {
  let win = app
    .get_webview_window(FLOAT_LABEL)
    .ok_or_else(|| "进度球窗口不存在".to_string())?;
  let open = MenuItem::with_id(&app, MENU_OPEN_ICLOUD, "打开 iCloud", true, None::<&str>)
    .map_err(|e| e.to_string())?;
  let hide = MenuItem::with_id(&app, MENU_HIDE, "隐藏进度球", true, None::<&str>)
    .map_err(|e| e.to_string())?;
  let menu = Menu::with_items(&app, &[&open, &hide]).map_err(|e| e.to_string())?;
  win.popup_menu(&menu).map_err(|e| e.to_string())
}
