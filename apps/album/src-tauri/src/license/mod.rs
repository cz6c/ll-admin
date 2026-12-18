//! 买断授权本机侧
//! 职责：机器码采集、license.token 读写；启动凭本地 token 通行
//! 适用：云相册备份助手一机一码

use std::fs;
use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Manager};

const TOKEN_FILE: &str = "license.token";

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
