//! iCloud 照片同步
//! 职责：设置、凭据、SQLite 断点、命名规则、sidecar 队列与 Tauri 命令
//! 适用：admin CS（Tauri）个人工具，不进 Web / server
//!
//! UI 线程：凡可能阻塞（sidecar 请求、auth_probe、钥匙串、SQLite）的 command
//! 一律 `pub async fn` + `tokio::task::spawn_blocking`，重活丢线程池，避免窗口「未响应」。
//! `icloudimg` 协议已自行 `thread::spawn`；仍与 sidecar **单飞锁**互斥，登录时缩略图会排队但不堵主线程。

mod account_book;
mod catalog_diff;
pub mod cloud_assets;
pub mod cloud_delete;
mod db;
mod disk_reconcile;
pub(crate) mod job_mem;
mod keyring_store;
pub(crate) mod media_protocol;
pub(crate) mod naming;
pub mod queue;
pub(crate) mod settings;
pub(crate) mod sidecar;
mod task;
pub(crate) mod types;

use std::sync::Mutex;

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

pub use queue::SidecarClientHandle;
/// 供 album 扫描识别同步命名 vs 异物
pub(crate) use naming::is_sync_asset_filename;
use settings::{
  clear_session_for_apple_id, load_settings, normalize_icloud_domain, resolve_output_dir,
  save_settings, session_has_files, session_has_files_for_apple_id, set_current_apple_id,
};

/**
 * 本地改名后同步 `assets.dest_path`（best-effort，失败不影响相册主流程）
 */
pub fn remap_dest_paths(app: &AppHandle, renames: &[(String, String)]) {
  if renames.is_empty() {
    return;
  }
  let Ok(path) = db::state_db_path(app) else {
    return;
  };
  if !path.is_file() {
    return;
  }
  let Ok(conn) = db::open_db(&path) else {
    return;
  };
  crate::sync_common::remap_assets_dest_paths(&conn, renames, "icloud_sync");
}

/**
 * 同步落盘目录写死：`{albumRoot}/iCloudSync`
 * @note 相册扫描异物收容用；未配相册根时返回 None
 */
pub(crate) fn resolve_sync_output_dir(app: &AppHandle) -> Option<PathBuf> {
  resolve_output_dir(app).ok().flatten()
}
use sidecar::{session_dir, SidecarClient, SidecarEvent, SIDECAR_PROTOCOL};
use types::IcloudSyncSettings;

/// 将 sidecar error 事件格式化为 `code` 或 `code: message` 供上层展示。
fn format_sidecar_error_event(event: &SidecarEvent, default_code: &str) -> String {
  let code = event.code.as_deref().unwrap_or(default_code);
  let message = event.message.as_deref().unwrap_or("");
  if code == types::error_codes::DOMAIN_MISMATCH && message.is_empty() {
    return format!(
      "{}: iCloud 区域与 Apple ID 不匹配，请在相册设置中切换",
      types::error_codes::DOMAIN_MISMATCH
    );
  }
  if message.is_empty() {
    code.to_string()
  } else {
    format!("{code}: {message}")
  }
}

static SIDECAR_PING: Mutex<()> = Mutex::new(());

/// auth_probe 结果：已认证 / 待 2FA / 会话不可用（伪 session 应由 sidecar 或调用方清盘）
enum AuthProbeOutcome {
  Authenticated,
  Need2fa {
    delivery_method: Option<String>,
    detail: Option<String>,
  },
  Unavailable {
    message: String,
  },
}

/// 向 sidecar 发 auth_probe（不带密码）；无落盘文件时直接 Unavailable
fn run_auth_probe(app: &AppHandle, client: &SidecarClient) -> Result<AuthProbeOutcome, String> {
  let settings = load_settings(app)?;
  let apple_id = settings.apple_id.trim().to_string();
  if apple_id.is_empty() {
    return Ok(AuthProbeOutcome::Unavailable {
      message: "请先填写 Apple ID".to_string(),
    });
  }
  if !session_has_files_for_apple_id(app, &apple_id)? {
    return Ok(AuthProbeOutcome::Unavailable {
      message: "未登录".to_string(),
    });
  }

  let session_path = session_dir(app)?;
  client.ensure_started(app).map_err(|e| e.to_string())?;

  let event = client
    .request(
      app,
      serde_json::json!({
        "cmd": "auth_probe",
        "apple_id": apple_id,
        "session_dir": session_path.to_string_lossy(),
        "icloud_domain": normalize_icloud_domain(&settings.icloud_domain),
      }),
    )
    .map_err(|e| e.to_string())?;

  match event.event_type.as_str() {
    "done" => Ok(AuthProbeOutcome::Authenticated),
    "need_2fa" => {
      let delivery_method = event
        .extra
        .get("delivery_method")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
          event
            .extra
            .get("deliveryMethod")
            .and_then(|v| v.as_str())
            .map(str::to_string)
        });
      let detail = event.detail.clone().or_else(|| event.message.clone());
      Ok(AuthProbeOutcome::Need2fa {
        delivery_method,
        detail,
      })
    }
    "error" => Ok(AuthProbeOutcome::Unavailable {
      message: format_sidecar_error_event(&event, types::error_codes::SESSION_EXPIRED),
    }),
    other => Err(format!("auth_probe 意外响应: type={other}")),
  }
}

/// 丢弃无效落盘 session，并清空 sidecar 内存态
fn discard_invalid_session(app: &AppHandle, client: &SidecarClient, apple_id: &str) {
  let _ = clear_session_for_apple_id(app, apple_id);
  let _ = reset_sidecar_auth(app, client);
}

/// 确保 sidecar 已认证（内存态或 session 目录恢复）。
/// 适用：start_job / resume 下载前；sidecar 进程重启后 login 页内存态会丢失。
/// @note 仅 auth_probe 恢复 session，禁止携带密码重登（设计铁律：auth 仅用户显式触发）。
pub(crate) fn ensure_sidecar_authenticated(
  app: &AppHandle,
  client: &SidecarClient,
) -> Result<(), String> {
  match run_auth_probe(app, client)? {
    AuthProbeOutcome::Authenticated => Ok(()),
    AuthProbeOutcome::Need2fa { .. } => Err(format!(
      "{}: 需要二次验证，请前往登录页完成验证",
      types::error_codes::NEED_2FA
    )),
    AuthProbeOutcome::Unavailable { message } => {
      if message == "未登录" {
        Err("请先登录 Apple ID".to_string())
      } else {
        Err(message)
      }
    }
  }
}

/// `icloud_sync_login` / `icloud_sync_submit_2fa` 成功时的状态
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcloudSyncLoginResult {
  /// `need_2fa` / `ok` / `error`
  pub status: String,
  /// pyicloud 2FA 投递方式：`sms` / `trusted_device` 等
  #[serde(skip_serializing_if = "Option::is_none")]
  pub delivery_method: Option<String>,
  /// 面向用户的 2FA 引导或错误摘要
  #[serde(skip_serializing_if = "Option::is_none")]
  pub detail: Option<String>,
  /// 机读错误码（status=error 时）
  #[serde(skip_serializing_if = "Option::is_none")]
  pub error_code: Option<String>,
  /// sidecar 输出的完整诊断（flags/hints/userActions 等）
  #[serde(skip_serializing_if = "Option::is_none")]
  pub diagnostic: Option<serde_json::Value>,
}

/// `icloud_sync_auth_state` 负载：凭据 / session 概况
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcloudSyncAuthStateResult {
  pub apple_id: String,
  pub has_password: bool,
  pub icloud_domain: String,
  /// session 目录是否有落盘文件；不保证仍有效
  pub session_present: bool,
  /// 当前 Apple ID 是否已有专属 session 文件（可能待 2FA，不保证仍可访问 Photos）
  pub session_for_current_apple_id: bool,
  /// UI 已登录：当前账号有落盘 session。不在本命令里 auth_probe / 清盘，避免重启 sidecar 时把仍有效的 cookie 误删
  pub logged_in: bool,
}

/// `icloud_sync_ping` 成功时的负载
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IcloudSyncPingResult {
  pub protocol: u32,
  pub agent: String,
}

// `(async)`：同步体仍跑在线程池，避免磁盘 I/O 堵 UI 主线程（Tauri 2）
#[tauri::command]
pub async fn icloud_sync_get_settings(app: AppHandle) -> Result<IcloudSyncSettings, String> {
  tokio::task::spawn_blocking(move || load_settings(&app))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

#[tauri::command]
pub async fn icloud_sync_save_settings(
  app: AppHandle,
  settings: IcloudSyncSettings,
) -> Result<(), String> {
  tokio::task::spawn_blocking(move || {
    save_settings(&app, &settings)?;
    // 换号时 save_settings 不会把上一账号的同步开关写到新号，策略要以落盘后的当前账号为准
    let saved = load_settings(&app)?;
    let apple_id = saved.apple_id.trim();
    if !apple_id.is_empty() {
      if let Ok(db_path) = db::state_db_path(&app) {
        if let Ok(conn) = db::open_db(&db_path) {
          let policy_on = saved.sync_shared_only_own_contributions && saved.sync_shared_library;
          let _ = db::apply_shared_contributor_skip_policy(
            &conn,
            apple_id,
            saved.cloudkit_user_record_id.as_deref(),
            policy_on,
          );
          let _ = app.emit(queue::CLOUD_STATE_CHANGED_EVENT, ());
        }
      }
    }
    Ok(())
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 清空 sidecar 进程内认证态；logout / 换号前调用
/// @note 旧 bundled exe 不支持 logout 时会重启 sidecar 并重试一次
pub(crate) fn reset_sidecar_auth(app: &AppHandle, client: &SidecarClient) -> Result<(), String> {
  fn send_logout(app: &AppHandle, client: &SidecarClient) -> Result<(), String> {
    client.ensure_started(app).map_err(|e| e.to_string())?;
    let event = client
      .request(
        app,
        serde_json::json!({
          "cmd": "logout",
        }),
      )
      .map_err(|e| e.to_string())?;

    match event.event_type.as_str() {
      "done" => Ok(()),
      "error" => Err(format_sidecar_error_event(
        &event,
        types::error_codes::AUTH_FAILED,
      )),
      other => Err(format!("logout 意外响应: type={other}")),
    }
  }

  match send_logout(app, client) {
    Ok(()) => Ok(()),
    Err(e)
      if e.contains("unknown cmd")
        || (e.contains("invalid_request") && e.contains("logout")) =>
    {
      log::warn!("icloud sidecar logout unsupported, restarting sidecar: {e}");
      client.stop().map_err(|err| err.to_string())?;
      send_logout(app, client)
    }
    Err(e) => Err(e),
  }
}

/// 保存当前 Apple ID 到用户表（不含密码）
/// @note Apple ID 变更时会 reset sidecar 并清除旧账号 session，避免误复用
/// @note 换号可能 reset sidecar（网络），必须离主线程
#[tauri::command]
pub async fn icloud_sync_set_credentials(
  app: AppHandle,
  apple_id: String,
  sidecar: State<'_, SidecarClientHandle>,
) -> Result<bool, String> {
  let apple_id = apple_id.trim().to_string();
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".to_string());
  }
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<bool, String> {
    let previous = load_settings(&app)?.apple_id.trim().to_string();
    let account_changed = !previous.is_empty() && !previous.eq_ignore_ascii_case(&apple_id);
    set_current_apple_id(&app, &apple_id)?;
    if account_changed {
      let _ = reset_sidecar_auth(&app, client.as_ref());
      clear_session_for_apple_id(&app, &previous)?;
    }
    Ok(account_changed)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 登录面板：曾用 Apple ID 列表（按最近使用排序）
#[tauri::command]
pub async fn icloud_sync_list_account_book(
  app: AppHandle,
) -> Result<Vec<account_book::AccountBookEntry>, String> {
  tokio::task::spawn_blocking(move || account_book::list_accounts_for_ui(&app))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

/// 登录成功后写入名册账号行；「记住我」只决定是否保留钥匙串密码，未勾选则删该号密码槽
#[tauri::command]
pub async fn icloud_sync_touch_account_book(
  app: AppHandle,
  apple_id: String,
  remember_password: bool,
) -> Result<(), String> {
  tokio::task::spawn_blocking(move || -> Result<(), String> {
    account_book::upsert_account(&app, &apple_id, remember_password)?;
    if !remember_password {
      keyring_store::delete_password(&app, &apple_id)?;
    }
    Ok(())
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 指定账号在名册/设置中开启「记住我」时返回钥匙串密码，供登录面板回填
/// @note 未记住时恒返回 None，避免无授权把明文送进前端
#[tauri::command]
pub async fn icloud_sync_get_remembered_password(
  app: AppHandle,
  apple_id: Option<String>,
) -> Result<Option<String>, String> {
  tokio::task::spawn_blocking(move || -> Result<Option<String>, String> {
    let settings = load_settings(&app)?;
    let target = apple_id
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .unwrap_or(settings.apple_id.as_str());
    if target.is_empty() {
      return Ok(None);
    }
    keyring_store::get_password(&app, target)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 勾选「记住我」且登录成功后写入该账号钥匙串；须先 touch 名册
#[tauri::command]
pub async fn icloud_sync_save_remembered_password(
  app: AppHandle,
  apple_id: String,
  password: String,
) -> Result<(), String> {
  tokio::task::spawn_blocking(move || -> Result<(), String> {
    let apple_id = apple_id.trim();
    if apple_id.is_empty() {
      return Err("Apple ID 不能为空".to_string());
    }
    if !account_book::remember_enabled_for(&app, apple_id)? {
      return Err("该账号未勾选记住我，不能写入钥匙串".to_string());
    }
    let password = password.trim();
    if password.is_empty() {
      return Err("密码不能为空".to_string());
    }
    keyring_store::set_password(&app, apple_id, password)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 登出：清 sidecar 内存态 + 当前账号 session 文件；保留 settings 中的 Apple ID（不碰钥匙串）
#[tauri::command]
pub async fn icloud_sync_logout(
  app: AppHandle,
  sidecar: State<'_, SidecarClientHandle>,
  clear_session: Option<bool>,
) -> Result<(), String> {
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<(), String> {
    reset_sidecar_auth(&app, client.as_ref())?;
    if clear_session.unwrap_or(true) {
      let settings = load_settings(&app)?;
      clear_session_for_apple_id(&app, &settings.apple_id)?;
    }
    log::info!("icloud.auth: logout");
    Ok(())
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 向 sidecar 发起 auth：密码由本次调用传入（一次性），不经钥匙串
/// @note 若磁盘已有 session：先 auth_probe；有效则拒重复登录；失效则清盘后再 SRP
/// @note `(async)` 必加：SRP/probe 可阻塞数十秒；同步 command 会跑主线程导致窗口「未响应」
#[tauri::command]
pub async fn icloud_sync_login(
  app: AppHandle,
  password: String,
  sidecar: State<'_, SidecarClientHandle>,
) -> Result<IcloudSyncLoginResult, String> {
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<IcloudSyncLoginResult, String> {
    let settings = load_settings(&app)?;

    let apple_id = settings.apple_id.trim().to_string();
    if apple_id.is_empty() {
      return Err("请先填写 Apple ID".to_string());
    }

    let password = password.trim().to_string();
    if password.is_empty() {
      return Err("请先填写 Apple ID 密码".to_string());
    }
    log::info!(
      "icloud.auth: login start apple_id={}",
      crate::diag::mask_apple_id(&apple_id)
    );

    if session_has_files_for_apple_id(&app, &apple_id)? {
      match run_auth_probe(&app, client.as_ref())? {
        AuthProbeOutcome::Authenticated => {
          return Err(format!(
            "{}: 请先退出当前登录后再重新登录",
            types::error_codes::ALREADY_LOGGED_IN
          ));
        }
        AuthProbeOutcome::Need2fa {
          delivery_method,
          detail,
        } => {
          // 已有 pending 2FA：交给面板输码，勿再 SRP
          return Ok(IcloudSyncLoginResult {
            status: "need_2fa".to_string(),
            delivery_method,
            detail,
            error_code: None,
            diagnostic: None,
          });
        }
        AuthProbeOutcome::Unavailable { .. } => {
          discard_invalid_session(&app, client.as_ref(), &apple_id);
        }
      }
    }

    let session_path = session_dir(&app)?;
    client.ensure_started(&app).map_err(|e| e.to_string())?;

    let event = client
      .request(
        &app,
        serde_json::json!({
          "cmd": "auth",
          "apple_id": apple_id,
          "password": password,
          "session_dir": session_path.to_string_lossy(),
          "icloud_domain": normalize_icloud_domain(&settings.icloud_domain),
        }),
      )
      .map_err(|e| e.to_string())?;

    let result = map_login_event(event)?;
    log::info!("icloud.auth: login result status={}", result.status);
    Ok(result)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 提交 2FA 验证码；sidecar 需处于 pending challenge 状态
/// @note `(async)`：validate/trust 走 Apple 网络，不可堵主线程
#[tauri::command]
pub async fn icloud_sync_submit_2fa(
  app: AppHandle,
  sidecar: State<'_, SidecarClientHandle>,
  code: String,
) -> Result<IcloudSyncLoginResult, String> {
  let code = code.trim().to_string();
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<IcloudSyncLoginResult, String> {
    client.ensure_started(&app).map_err(|e| e.to_string())?;

    log::info!("icloud.auth: submit 2fa");
    let event = client
      .request(
        &app,
        serde_json::json!({
          "cmd": "auth_2fa",
          "code": code,
        }),
      )
      .map_err(|e| {
        log::warn!("icloud.auth: submit 2fa failed: {e}");
        e.to_string()
      })?;

    let result = map_login_event(event)?;
    log::info!("icloud.auth: 2fa result status={}", result.status);
    Ok(result)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 用户显式重发 2FA 推送（不会在提交失败时自动调用）
#[tauri::command]
pub async fn icloud_sync_resend_2fa(
  app: AppHandle,
  sidecar: State<'_, SidecarClientHandle>,
) -> Result<IcloudSyncLoginResult, String> {
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<IcloudSyncLoginResult, String> {
    client.ensure_started(&app).map_err(|e| e.to_string())?;

    log::info!("icloud.auth: resend 2fa");
    let event = client
      .request(
        &app,
        serde_json::json!({
          "cmd": "auth_2fa_resend",
        }),
      )
      .map_err(|e| {
        log::warn!("icloud.auth: resend 2fa failed: {e}");
        e.to_string()
      })?;

    map_login_event(event)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 读取凭据 / session 概况（不含密码明文）
/// @note UI `logged_in` 只看当前账号是否有落盘 session；不打 Apple、不清盘。
/// @note 探活 / 清伪 session 留给 `ensure_sidecar_authenticated`、显式 login / logout。
#[tauri::command]
pub async fn icloud_sync_auth_state(app: AppHandle) -> Result<IcloudSyncAuthStateResult, String> {
  tokio::task::spawn_blocking(move || -> Result<IcloudSyncAuthStateResult, String> {
    let settings = load_settings(&app)?;
    let apple_id = settings.apple_id.clone();
    let has_files = session_has_files_for_apple_id(&app, &apple_id)?;

    Ok(IcloudSyncAuthStateResult {
      apple_id: settings.apple_id.clone(),
      has_password: keyring_store::has_password_for_apple_id(&app, &apple_id)?,
      icloud_domain: normalize_icloud_domain(&settings.icloud_domain),
      session_present: session_has_files(&app)?,
      session_for_current_apple_id: has_files,
      logged_in: has_files,
    })
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

fn diagnostic_from_event(event: &SidecarEvent) -> Option<serde_json::Value> {
  event.extra.get("diagnostic").cloned()
}

fn map_login_event(event: SidecarEvent) -> Result<IcloudSyncLoginResult, String> {
  let delivery_method = event
    .extra
    .get("delivery_method")
    .and_then(|v| v.as_str())
    .map(str::to_string)
    .or_else(|| {
      event
        .extra
        .get("deliveryMethod")
        .and_then(|v| v.as_str())
        .map(str::to_string)
    });
  let detail = event.detail.clone().or_else(|| event.message.clone());
  let diagnostic = diagnostic_from_event(&event);

  match event.event_type.as_str() {
    "need_2fa" => Ok(IcloudSyncLoginResult {
      status: "need_2fa".to_string(),
      delivery_method,
      detail,
      error_code: None,
      diagnostic,
    }),
    "done" => Ok(IcloudSyncLoginResult {
      status: "ok".to_string(),
      delivery_method: None,
      detail: None,
      error_code: None,
      diagnostic: None,
    }),
    "error" => {
      let code = event
        .code
        .unwrap_or_else(|| types::error_codes::AUTH_FAILED.to_string());
      let message = event.message.unwrap_or_default();
      Ok(IcloudSyncLoginResult {
        status: "error".to_string(),
        delivery_method: None,
        detail: if message.is_empty() {
          None
        } else {
          Some(message)
        },
        error_code: Some(code),
        diagnostic,
      })
    }
    other => Err(format!("auth 意外响应: type={other}")),
  }
}

/// 启动 sidecar 并返回 agent 版本（开发/冒烟用）
#[tauri::command]
pub async fn icloud_sync_ping(
  app: AppHandle,
  sidecar: State<'_, SidecarClientHandle>,
) -> Result<IcloudSyncPingResult, String> {
  let client = sidecar.client();
  tokio::task::spawn_blocking(move || -> Result<IcloudSyncPingResult, String> {
    let _guard = SIDECAR_PING
      .lock()
      .map_err(|_| "sidecar ping lock poisoned".to_string())?;
    client.ensure_started(&app).map_err(|e| e.to_string())?;
    Ok(IcloudSyncPingResult {
      protocol: SIDECAR_PROTOCOL,
      agent: client.agent_version().map_err(|e| e.to_string())?,
    })
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::icloud_sync::types::error_codes;

  #[test]
  fn map_login_event_need_2fa() {
    let event = SidecarEvent {
      event_type: "need_2fa".to_string(),
      cmd: Some("auth".to_string()),
      protocol: None,
      agent: None,
      code: Some(error_codes::NEED_2FA.to_string()),
      message: None,
      detail: None,
      step: None,
      items: None,
      extra: Default::default(),
    };
    let result = map_login_event(event).expect("need_2fa");
    assert_eq!(result.status, "need_2fa");
  }

  #[test]
  fn map_login_event_done() {
    let event = SidecarEvent {
      event_type: "done".to_string(),
      cmd: Some("auth".to_string()),
      protocol: None,
      agent: None,
      code: None,
      message: None,
      detail: None,
      step: None,
      items: None,
      extra: Default::default(),
    };
    let result = map_login_event(event).expect("ok");
    assert_eq!(result.status, "ok");
  }

  #[test]
  fn map_login_event_error_with_diagnostic() {
    let mut extra = std::collections::HashMap::new();
    extra.insert(
      "diagnostic".to_string(),
      serde_json::json!({"hints": ["WEBAUTH_MISSING_AFTER_2FA"]}),
    );
    let event = SidecarEvent {
      event_type: "error".to_string(),
      cmd: Some("auth_2fa".to_string()),
      protocol: None,
      agent: None,
      code: Some(error_codes::AUTH_FAILED.to_string()),
      message: Some("session not ready".to_string()),
      detail: None,
      step: None,
      items: None,
      extra,
    };
    let result = map_login_event(event).expect("structured error");
    assert_eq!(result.status, "error");
    assert_eq!(result.error_code.as_deref(), Some(error_codes::AUTH_FAILED));
    assert!(result.diagnostic.is_some());
  }

  #[test]
  fn map_login_event_error_legacy() {
    let event = SidecarEvent {
      event_type: "error".to_string(),
      cmd: Some("auth".to_string()),
      protocol: None,
      agent: None,
      code: Some(error_codes::AUTH_FAILED.to_string()),
      message: Some("bad credentials".to_string()),
      detail: None,
      step: None,
      items: None,
      extra: Default::default(),
    };
    let result = map_login_event(event).expect("structured error");
    assert_eq!(result.status, "error");
    assert_eq!(result.error_code.as_deref(), Some(error_codes::AUTH_FAILED));
    assert_eq!(result.detail.as_deref(), Some("bad credentials"));
  }
}
