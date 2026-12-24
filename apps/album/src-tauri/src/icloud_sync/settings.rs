//! iCloud 同步非敏感配置读写
//! 职责：主目录 `app.db` 的 `icloud_user` 按当前账号读写同步开关
//! 适用：登录面板、同步页账号设置与队列读配置；下载并发为编译期常量 `DOWNLOAD_CONCURRENCY`

use std::fs;
use std::path::{Path, PathBuf};

use tauri::{AppHandle, Manager};

use super::types::IcloudSyncSettings;
use crate::local_store;

/// 规整 iCloud 根域：产品仅支持中国大陆 `cn`（忽略入参中的其它值）
pub fn normalize_icloud_domain(_raw: &str) -> String {
  "cn".to_string()
}

/// pyicloud session 文件名 stem（与 sidecar agent.py 一致）；keyring user、密码回退文件名共用
pub fn apple_id_session_stem(apple_id: &str) -> String {
  apple_id
    .chars()
    .filter(|c| c.is_alphanumeric() || *c == '_')
    .collect()
}

/// 指定 Apple ID 的 session / cookie 落盘路径
pub fn session_paths_for_apple_id(
  session_dir: &Path,
  apple_id: &str,
) -> (PathBuf, PathBuf) {
  let stem = apple_id_session_stem(apple_id.trim());
  (
    session_dir.join(format!("{stem}.session")),
    session_dir.join(stem),
  )
}

/// 当前 Apple ID 是否已有 session 落盘（不表示仍有效）
pub fn session_has_files_for_apple_id(app: &AppHandle, apple_id: &str) -> Result<bool, String> {
  let trimmed = apple_id.trim();
  if trimmed.is_empty() {
    return Ok(false);
  }
  let dir = super::sidecar::session_dir(app)?;
  let (session_path, cookie_path) = session_paths_for_apple_id(&dir, trimmed);
  Ok(session_path.is_file() || cookie_path.is_file())
}

/// session 目录是否已有任意 cookie 等持久化文件（供 auth_state 展示，不表示仍有效）
pub fn session_has_files(app: &AppHandle) -> Result<bool, String> {
  let dir = super::sidecar::session_dir(app)?;
  if !dir.is_dir() {
    return Ok(false);
  }
  Ok(std::fs::read_dir(&dir)
    .map_err(|e| format!("读取 session 目录失败: {e}"))?
    .filter_map(Result::ok)
    .any(|entry| entry.path().is_file()))
}

/// 清除指定 Apple ID 的 session 落盘文件（登出 / 换号时）
pub fn clear_session_for_apple_id(app: &AppHandle, apple_id: &str) -> Result<(), String> {
  let trimmed = apple_id.trim();
  if trimmed.is_empty() {
    return Ok(());
  }
  let dir = super::sidecar::session_dir(app)?;
  let (session_path, cookie_path) = session_paths_for_apple_id(&dir, trimmed);
  for path in [session_path, cookie_path] {
    if path.is_file() {
      std::fs::remove_file(&path).map_err(|e| format!("删除 session 文件失败: {e}"))?;
    }
  }
  Ok(())
}

/// iCloud 同步数据根目录：`<appData>/icloud-sync`
pub fn icloud_sync_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  let dir = base.join("icloud-sync");
  fs::create_dir_all(&dir).map_err(|e| format!("创建 iCloud 下载目录失败: {e}"))?;
  Ok(dir)
}

fn settings_from_user(user: &local_store::IcloudUserRow) -> IcloudSyncSettings {
  IcloudSyncSettings {
    apple_id: user.apple_id.clone(),
    icloud_domain: normalize_icloud_domain("cn"),
    remember_password: user.remember_password,
    sync_hidden_album: user.sync_hidden_album,
    sync_shared_library: user.sync_shared_library,
    sync_shared_only_own_contributions: user.sync_shared_only_own_contributions,
    batch_remove_skip_recent_year: false,
    cloudkit_user_record_id: user.cloudkit_user_record_id.clone(),
  }
}

/// 读取当前账号的同步设置；没有账号时返回默认值
/// @note `icloud_domain` 固定为 `cn`
pub fn load_settings(app: &AppHandle) -> Result<IcloudSyncSettings, String> {
  let conn = local_store::open(app)?;
  Ok(match local_store::current_user(&conn)? {
    Some(user) => settings_from_user(&user),
    None => IcloudSyncSettings::default(),
  })
}

/// 保存当前账号的同步设置（不含密码）
/// @note 若传入的 Apple ID 与当前账号不同，只切换当前账号并更新「记住我」，不把上一账号的同步开关带过去
pub fn save_settings(app: &AppHandle, settings: &IcloudSyncSettings) -> Result<(), String> {
  let apple_id = settings.apple_id.trim();
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".into());
  }
  let conn = local_store::open(app)?;
  let current = local_store::current_user(&conn)?;
  let switching = current
    .as_ref()
    .map(|user| !user.apple_id.eq_ignore_ascii_case(apple_id))
    .unwrap_or(true);
  let mut row = local_store::find_user(&conn, apple_id)?.unwrap_or(local_store::IcloudUserRow {
    apple_id: apple_id.to_string(),
    remember_password: false,
    last_used_at: 0,
    sync_hidden_album: false,
    sync_shared_library: false,
    sync_shared_only_own_contributions: false,
    cloudkit_user_record_id: None,
  });
  row.remember_password = settings.remember_password;
  row.last_used_at = chrono::Utc::now().timestamp();
  if !switching {
    row.sync_hidden_album = settings.sync_hidden_album;
    row.sync_shared_library = settings.sync_shared_library;
    row.sync_shared_only_own_contributions = settings.sync_shared_only_own_contributions;
    row.cloudkit_user_record_id = settings.cloudkit_user_record_id.clone();
  }
  local_store::upsert_user(&conn, &row)
}

/// 把指定 Apple ID 设为当前账号；已有同步开关保持不变
pub fn set_current_apple_id(app: &AppHandle, apple_id: &str) -> Result<(), String> {
  let apple_id = apple_id.trim();
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".into());
  }
  let conn = local_store::open(app)?;
  let mut row = local_store::find_user(&conn, apple_id)?.unwrap_or(local_store::IcloudUserRow {
    apple_id: apple_id.to_string(),
    remember_password: false,
    last_used_at: 0,
    sync_hidden_album: false,
    sync_shared_library: false,
    sync_shared_only_own_contributions: false,
    cloudkit_user_record_id: None,
  });
  row.last_used_at = chrono::Utc::now().timestamp();
  local_store::upsert_user(&conn, &row)
}

/// 落盘目录写死：`{albumRoot}/iCloudSync`；相册根未配置时返回 None
pub fn resolve_output_dir(app: &AppHandle) -> Result<Option<PathBuf>, String> {
  let root_dir = load_album_root_dir(app)?;
  if root_dir.trim().is_empty() {
    return Ok(None);
  }
  Ok(Some(Path::new(root_dir.trim()).join("iCloudSync")))
}

/// 读取相册根目录（用于 audit 路径等）
pub fn load_album_root_dir(app: &AppHandle) -> Result<String, String> {
  Ok(crate::album::settings::load_settings(app)?.root_dir)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn normalize_icloud_domain_always_cn() {
    assert_eq!(normalize_icloud_domain("cn"), "cn");
    assert_eq!(normalize_icloud_domain("CN"), "cn");
    assert_eq!(normalize_icloud_domain("com"), "cn");
    assert_eq!(normalize_icloud_domain("other"), "cn");
  }
}
