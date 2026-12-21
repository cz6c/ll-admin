//! 买断授权本机侧
//! 职责：机器码采集、向授权服务激活、license.token 读写；启动凭本地 token 通行
//! 适用：云相册备份助手一机一码
//! @note 激活 HTTP 走 Rust reqwest，避开 WebView fetch 的 CORS/CSP/COEP

use std::fs;
use std::path::PathBuf;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const TOKEN_FILE: &str = "license.token";
/// 激活请求超时；本机/公网偶发慢启动，短于业务可接受等待
const ACTIVATE_TIMEOUT: Duration = Duration::from_secs(15);

/// 授权本地状态（给前端激活页 / 路由守卫）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseState {
  /// 是否已有本地下发码
  pub activated: bool,
  /// 机器码（激活上报用）
  pub machine_id: String,
  /// 下发码尾号（可选展示；未激活为空）
  pub token_tail: String,
}

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base.join(TOKEN_FILE))
}

fn read_token(app: &AppHandle) -> Result<Option<String>, String> {
  let path = token_path(app)?;
  if !path.exists() {
    return Ok(None);
  }
  let raw = fs::read_to_string(&path).map_err(|e| format!("读取授权文件失败: {e}"))?;
  let token = raw.trim().to_string();
  if token.is_empty() {
    return Ok(None);
  }
  Ok(Some(token))
}

fn write_token(app: &AppHandle, token: &str) -> Result<(), String> {
  let path = token_path(app)?;
  fs::write(&path, token.trim()).map_err(|e| format!("写入授权文件失败: {e}"))
}

/// 采集机器码：稳定字段 hash（Windows：MachineGuid + C: 卷序列号）
/// 失败时降级为 hostname，仍须可复现
pub fn collect_machine_id() -> String {
  let mut parts: Vec<String> = Vec::new();

  #[cfg(windows)]
  {
    if let Some(guid) = read_windows_machine_guid() {
      parts.push(guid);
    }
    if let Some(serial) = read_windows_volume_serial(r"C:\") {
      parts.push(serial);
    }
  }

  if let Ok(host) = hostname() {
    parts.push(host);
  }

  if parts.is_empty() {
    parts.push("unknown-machine".into());
  }

  blake3::hash(parts.join("|").as_bytes()).to_hex().to_string()
}

fn hostname() -> Result<String, ()> {
  std::env::var("COMPUTERNAME")
    .or_else(|_| std::env::var("HOSTNAME"))
    .map_err(|_| ())
}

#[cfg(windows)]
fn read_windows_machine_guid() -> Option<String> {
  use std::process::Command;
  let output = Command::new("powershell")
    .args([
      "-NoProfile",
      "-Command",
      "(Get-ItemProperty -Path 'HKLM:\\SOFTWARE\\Microsoft\\Cryptography' -Name MachineGuid).MachineGuid",
    ])
    .output()
    .ok()?;
  if !output.status.success() {
    return None;
  }
  let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
  if s.is_empty() {
    None
  } else {
    Some(s)
  }
}

#[cfg(windows)]
fn read_windows_volume_serial(root: &str) -> Option<String> {
  use std::os::windows::ffi::OsStrExt;
  use windows::core::PCWSTR;
  use windows::Win32::Storage::FileSystem::GetVolumeInformationW;

  let wide: Vec<u16> = std::ffi::OsStr::new(root)
    .encode_wide()
    .chain(std::iter::once(0))
    .collect();
  let mut serial: u32 = 0;
  // SAFETY: 仅取卷序列号；名称缓冲区传 None
  let ok = unsafe {
    GetVolumeInformationW(
      PCWSTR(wide.as_ptr()),
      None,
      Some(&mut serial as *mut u32),
      None,
      None,
      None,
    )
  };
  if ok.is_ok() && serial != 0 {
    Some(format!("{serial:08X}"))
  } else {
    None
  }
}

/// 对齐 Nest `ResultData`：业务码在 body.code，不以 HTTP 状态为准
#[derive(Debug, Deserialize)]
struct ActivateApiBody {
  code: i32,
  msg: Option<String>,
  data: Option<ActivateApiData>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ActivateApiData {
  /// 下发码；激活成功时非空
  license_token: Option<String>,
}

/// 向服务端激活并落盘下发码；机器码由本机采集，不信任前端传入
fn activate_and_store(app: &AppHandle, code: &str) -> Result<String, String> {
  let code = code.trim();
  if code.is_empty() {
    return Err("请输入激活码".into());
  }
  let machine_id = collect_machine_id();
  let url = format!("{}/license/activate", crate::api_base::api_base()?);
  let client = reqwest::blocking::Client::builder()
    .timeout(ACTIVATE_TIMEOUT)
    .build()
    .map_err(|e| format!("创建激活客户端失败: {e}"))?;

  let response = client
    .post(&url)
    .json(&serde_json::json!({ "code": code, "machineId": machine_id }))
    .send()
    .map_err(|e| format!("激活服务不可用: {e}"))?;

  let status = response.status();
  let body: ActivateApiBody = response
    .json()
    .map_err(|e| format!("激活响应无法解析（HTTP {status}）: {e}"))?;

  if body.code != 200 {
    return Err(
      body
        .msg
        .unwrap_or_else(|| format!("激活失败（{}）", body.code)),
    );
  }
  let token = body
    .data
    .and_then(|d| d.license_token)
    .map(|t| t.trim().to_string())
    .filter(|t| !t.is_empty())
    .ok_or_else(|| "激活成功但未返回下发码".to_string())?;

  write_token(app, &token)?;
  Ok(token)
}

#[tauri::command]
pub async fn license_get_state(app: AppHandle) -> Result<LicenseState, String> {
  tokio::task::spawn_blocking(move || {
    let machine_id = collect_machine_id();
    let token = read_token(&app)?;
    let token_tail = token
      .as_ref()
      .map(|t| {
        if t.len() <= 8 {
          t.clone()
        } else {
          t[t.len() - 8..].to_string()
        }
      })
      .unwrap_or_default();
    Ok(LicenseState {
      activated: token.is_some(),
      machine_id,
      token_tail,
    })
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 在线激活：前端只传激活码；HTTP 与落盘在本机完成
#[tauri::command]
pub async fn license_activate(app: AppHandle, code: String) -> Result<String, String> {
  tokio::task::spawn_blocking(move || activate_and_store(&app, &code))
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

#[tauri::command]
pub async fn license_save_token(app: AppHandle, token: String) -> Result<(), String> {
  tokio::task::spawn_blocking(move || {
    let t = token.trim();
    if t.is_empty() {
      return Err("下发码为空".into());
    }
    write_token(&app, t)
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}

#[tauri::command]
pub async fn license_clear_token(app: AppHandle) -> Result<(), String> {
  tokio::task::spawn_blocking(move || {
    let path = token_path(&app)?;
    if path.exists() {
      fs::remove_file(&path).map_err(|e| format!("清除授权文件失败: {e}"))?;
    }
    Ok(())
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}
