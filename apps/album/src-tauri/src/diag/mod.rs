//! 本机诊断日志
//! 职责：前端经 diag_write 落盘；收集脱敏后的 meta / snapshot / 轮转日志 / iCloud 登录诊断 / sidecar stderr，打成 zip
//! 适用：前端 diagInfo/diagWarn/diagError、设置页「导出诊断包」「打开日志目录」；不上传服务器
//! @note 禁止打入 license.token、密码、验证码、session、照片原文件、media.db 全库

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager};
use zip::write::SimpleFileOptions;
use zip::ZipWriter;

use crate::album;
use crate::icloud_sync;
use crate::license;

/// 单文件约 2MB；与 plugin-log `max_file_size` 对齐，导出时只带现有轮转文件
pub const LOG_MAX_FILE_SIZE: u128 = 2 * 1024 * 1024;
/// 当前文件 + 轮转份数合计 5
pub const LOG_KEEP_FILES: usize = 5;

/// 导出包内 meta.json：版本、系统、机器码与授权概况（无 token 明文）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagMeta {
  app_version: String,
  os: String,
  arch: String,
  machine_id: String,
  /// 有进程缓存时给出是否放行；尚未校验过则为空
  activated: Option<bool>,
  block_reason: String,
  /// 下发码尾号，不含完整 token
  token_tail: String,
  exported_at: String,
}

/// 导出包内 snapshot.json：相册根、同步开关、当前任务（Apple ID 已脱敏）
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct DiagSnapshot {
  album_root_dir: String,
  icloud: IcloudDiagSnapshot,
  jobs: Vec<JobDiagSnapshot>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct IcloudDiagSnapshot {
  apple_id_masked: String,
  icloud_domain: String,
  remember_password: bool,
  sync_hidden_album: bool,
  sync_shared_library: bool,
  sync_shared_only_own_contributions: bool,
  session_for_current_apple_id: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct JobDiagSnapshot {
  job_id: i64,
  task_type: String,
  status: String,
  apple_id_masked: String,
  total: u32,
  done: u32,
  failed: u32,
  pending: u32,
}

/// Apple ID 脱敏：与 sidecar `mask_apple_id` 同一规则，避免诊断包出现完整邮箱
pub fn mask_apple_id(apple_id: &str) -> String {
  let trimmed = apple_id.trim();
  if trimmed.is_empty() {
    return String::new();
  }
  match trimmed.split_once('@') {
    None => {
      let head: String = trimmed.chars().take(2).collect();
      format!("{head}***")
    }
    Some((local, domain)) => {
      let take = if local.chars().count() > 2 { 2 } else { 1 };
      let head: String = local.chars().take(take).collect();
      format!("{head}***@{domain}")
    }
  }
}

fn log_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = app
    .path()
    .app_log_dir()
    .map_err(|e| format!("无法解析日志目录: {e}"))?;
  fs::create_dir_all(&dir).map_err(|e| format!("创建日志目录失败: {e}"))?;
  Ok(dir)
}

fn redact_text(text: &str, secrets: &[String]) -> String {
  let mut out = text.to_string();
  for secret in secrets {
    if secret.len() >= 3 {
      out = out.replace(secret, &mask_apple_id(secret));
    }
  }
  out
}

fn zip_bytes(zip: &mut ZipWriter<File>, name: &str, bytes: &[u8]) -> Result<(), String> {
  zip
    .start_file(name, SimpleFileOptions::default())
    .map_err(|e| format!("写入诊断包失败: {e}"))?;
  zip
    .write_all(bytes)
    .map_err(|e| format!("写入诊断包失败: {e}"))?;
  Ok(())
}

fn collect_log_files(dir: &Path) -> Result<Vec<PathBuf>, String> {
  if !dir.is_dir() {
    return Ok(Vec::new());
  }
  let mut files = Vec::new();
  for entry in fs::read_dir(dir).map_err(|e| format!("读取日志目录失败: {e}"))? {
    let entry = entry.map_err(|e| format!("读取日志目录失败: {e}"))?;
    let path = entry.path();
    if path.is_file() {
      if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
        if name.ends_with(".log") {
          files.push(path);
        }
      }
    }
  }
  files.sort();
  Ok(files)
}

fn build_snapshot(app: &AppHandle) -> Result<(DiagSnapshot, Vec<String>), String> {
  let album_settings = album::settings::load_settings(app)?;
  let icloud_settings = icloud_sync::settings::load_settings(app)?;
  let apple_id = icloud_settings.apple_id.clone();
  let session_ok = icloud_sync::settings::session_has_files_for_apple_id(app, &apple_id).unwrap_or(false);
  let mut secrets = Vec::new();
  if !apple_id.trim().is_empty() {
    secrets.push(apple_id.clone());
  }

  let mut jobs = Vec::new();
  if let Ok(rows) = icloud_sync::job_mem::list_all() {
    for job in rows {
      if !job.apple_id.trim().is_empty() && !secrets.iter().any(|s| s == &job.apple_id) {
        secrets.push(job.apple_id.clone());
      }
      jobs.push(JobDiagSnapshot {
        job_id: job.id,
        task_type: format!("{:?}", job.task_type).to_ascii_lowercase(),
        status: format!("{:?}", job.status),
        apple_id_masked: mask_apple_id(&job.apple_id),
        total: job.total_count,
        done: job.done_count,
        failed: job.failed_count,
        pending: job.pending_count,
      });
    }
  }

  Ok((
    DiagSnapshot {
      album_root_dir: album_settings.root_dir,
      icloud: IcloudDiagSnapshot {
        apple_id_masked: mask_apple_id(&apple_id),
        icloud_domain: icloud_settings.icloud_domain,
        remember_password: icloud_settings.remember_password,
        sync_hidden_album: icloud_settings.sync_hidden_album,
        sync_shared_library: icloud_settings.sync_shared_library,
        sync_shared_only_own_contributions: icloud_settings.sync_shared_only_own_contributions,
        session_for_current_apple_id: session_ok,
      },
      jobs,
    },
    secrets,
  ))
}

fn write_diag_zip(app: &AppHandle, dest: &Path, sidecar_tail: &str) -> Result<(), String> {
  let license = license::snapshot_for_diag(app);
  let (snapshot, secrets) = build_snapshot(app)?;
  let meta = DiagMeta {
    app_version: app.package_info().version.to_string(),
    os: std::env::consts::OS.to_string(),
    arch: std::env::consts::ARCH.to_string(),
    machine_id: license.machine_id.clone(),
    activated: license.activated,
    block_reason: license.block_reason.clone(),
    token_tail: license.token_tail.clone(),
    exported_at: chrono::Local::now().to_rfc3339(),
  };

  if let Some(parent) = dest.parent() {
    fs::create_dir_all(parent).map_err(|e| format!("无法创建导出目录: {e}"))?;
  }
  let file = File::create(dest).map_err(|e| format!("无法创建诊断包: {e}"))?;
  let mut zip = ZipWriter::new(file);

  let meta_json = serde_json::to_vec_pretty(&meta).map_err(|e| format!("序列化 meta 失败: {e}"))?;
  zip_bytes(&mut zip, "meta.json", &meta_json)?;
  let snapshot_json =
    serde_json::to_vec_pretty(&snapshot).map_err(|e| format!("序列化 snapshot 失败: {e}"))?;
  zip_bytes(&mut zip, "snapshot.json", &snapshot_json)?;

  let logs = collect_log_files(&log_dir(app)?)?;
  for path in logs {
    let name = path
      .file_name()
      .and_then(|n| n.to_str())
      .unwrap_or("app.log");
    let raw = match fs::read(&path) {
      Ok(bytes) => String::from_utf8_lossy(&bytes).into_owned(),
      Err(_) => String::new(),
    };
    let redacted = redact_text(&raw, &secrets);
    zip_bytes(&mut zip, &format!("logs/{name}"), redacted.as_bytes())?;
  }

  if let Ok(session_dir) = icloud_sync::sidecar::session_dir(app) {
    let diag_path = session_dir.join("auth-diagnostic.json");
    if diag_path.is_file() {
      let raw = fs::read_to_string(&diag_path).unwrap_or_default();
      let redacted = redact_text(&raw, &secrets);
      zip_bytes(&mut zip, "icloud/auth-diagnostic.json", redacted.as_bytes())?;
    }
  }

  let tail = redact_text(sidecar_tail, &secrets);
  zip_bytes(&mut zip, "sidecar-stderr-tail.txt", tail.as_bytes())?;

  zip
    .finish()
    .map_err(|e| format!("完成诊断包失败: {e}"))?;
  Ok(())
}

/// 把脱敏诊断包写到用户选定的 zip 路径
#[tauri::command]
pub async fn diag_export(
  app: AppHandle,
  dest_path: String,
  sidecar: tauri::State<'_, icloud_sync::SidecarClientHandle>,
) -> Result<String, String> {
  let dest = dest_path.trim().to_string();
  if dest.is_empty() {
    return Err("导出路径为空".into());
  }
  if !dest.to_ascii_lowercase().ends_with(".zip") {
    return Err("诊断包须保存为 .zip".into());
  }
  let tail = sidecar.client().stderr_tail();
  let app_for_zip = app.clone();
  let dest_clone = dest.clone();
  tokio::task::spawn_blocking(move || write_diag_zip(&app_for_zip, Path::new(&dest_clone), &tail))
    .await
    .map_err(|e| format!("后台任务失败: {e}"))??;
  log::info!("diag: exported package");
  Ok(dest)
}

/// 前端诊断单条上限；超长多半是误把整段响应打进来，截断以免撑爆轮转文件
const DIAG_WRITE_MAX_CHARS: usize = 2000;

/// 前端诊断写入本机日志
/// 职责：替代 `@tauri-apps/plugin-log` 的前端入口，由 Rust 的 `log` 宏统一落盘
/// @note 不依赖 npm 日志插件，避免插件前后端次版本必须对齐；未知 level 按 info 记
#[tauri::command]
pub async fn diag_write(level: String, message: String) {
  let text: String = message.chars().take(DIAG_WRITE_MAX_CHARS).collect();
  match level.as_str() {
    "warn" => log::warn!("{text}"),
    "error" => log::error!("{text}"),
    _ => log::info!("{text}"),
  }
}

/// 用系统文件管理器打开本机日志目录（目录不存在则先创建）
#[tauri::command]
pub async fn diag_open_log_dir(app: AppHandle) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  let dir = tokio::task::spawn_blocking({
    let app = app.clone();
    move || log_dir(&app)
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))??;
  app
    .opener()
    .open_path(dir.to_string_lossy().as_ref(), None::<&str>)
    .map_err(|e| format!("打开日志目录失败: {e}"))
}

#[cfg(test)]
mod tests {
  use super::mask_apple_id;

  #[test]
  fn mask_apple_id_hides_local_part() {
    assert_eq!(mask_apple_id("ab@example.com"), "a***@example.com");
    assert_eq!(mask_apple_id("user@example.com"), "us***@example.com");
    assert_eq!(mask_apple_id(""), "");
  }
}
