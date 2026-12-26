//! Apple ID 密码凭据存取（按账号分槽）
//! 职责：优先 OS keyring，成功时不保留明文；仅钥匙串不可用时回退 `icloud-sync-password.{stem}.local`
//! 适用：「记住我」且登录成功后写入；旧版单槽密码不迁移，用户重新登录即可

use std::fs;
use std::path::PathBuf;

use keyring::Entry;
use tauri::AppHandle;

use super::account_book::remember_enabled_for;
use super::settings::{apple_id_session_stem, icloud_sync_dir};

const SERVICE: &str = "com.ll.admin.icloud-sync";

fn entry_for_user(user: &str) -> Result<Entry, String> {
  Entry::new(SERVICE, user).map_err(|e| format!("打开凭据库失败: {e}"))
}

fn fallback_path_for_stem(app: &AppHandle, stem: &str) -> Result<PathBuf, String> {
  let base = icloud_sync_dir(app)?;
  Ok(base.join(format!("icloud-sync-password.{stem}.local")))
}

fn read_fallback_file(path: &PathBuf) -> Result<Option<String>, String> {
  if !path.exists() {
    return Ok(None);
  }
  let raw = fs::read_to_string(path).map_err(|e| format!("读取本地密码回退文件失败: {e}"))?;
  let password = raw.trim().to_string();
  if password.is_empty() {
    Ok(None)
  } else {
    Ok(Some(password))
  }
}

fn write_fallback_file(path: &PathBuf, password: &str) -> Result<(), String> {
  let password = password.trim();
  if password.is_empty() {
    if path.exists() {
      match fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(format!("删除本地密码回退文件失败: {e}")),
      }
    } else {
      Ok(())
    }
  } else {
    if let Some(parent) = path.parent() {
      fs::create_dir_all(parent).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
    }
    fs::write(path, password).map_err(|e| format!("写入本地密码回退文件失败: {e}"))
  }
}

/// 钥匙串读取结果：区分「确实没有」与「钥匙串不可用」，后者不能据此删回退文件
enum KeyringRead {
  Found(String),
  Missing,
  Unavailable(String),
}

fn read_keyring(user: &str) -> KeyringRead {
  let entry = match entry_for_user(user) {
    Ok(entry) => entry,
    Err(e) => return KeyringRead::Unavailable(e),
  };
  match entry.get_password() {
    Ok(p) if !p.is_empty() => KeyringRead::Found(p),
    Ok(_) | Err(keyring::Error::NoEntry) => KeyringRead::Missing,
    Err(e) => KeyringRead::Unavailable(format!("{e}")),
  }
}

fn remove_fallback_file(path: &PathBuf) {
  if !path.exists() {
    return;
  }
  if let Err(e) = write_fallback_file(path, "") {
    log::warn!("清理本地密码回退文件失败: {e}");
  }
}

fn get_password_for_user(_app: &AppHandle, user: &str, fallback: &PathBuf) -> Result<Option<String>, String> {
  match read_keyring(user) {
    KeyringRead::Found(p) => {
      // 旧版本无论钥匙串是否成功都会写明文回退；确认钥匙串可读后再删
      remove_fallback_file(fallback);
      return Ok(Some(p));
    }
    KeyringRead::Missing => {
      // 钥匙串可用但没有该项：若只剩旧回退文件，迁入钥匙串成功后再删明文
      let Some(pw) = read_fallback_file(fallback)? else {
        return Ok(None);
      };
      if let Ok(entry) = entry_for_user(user) {
        if entry.set_password(&pw).is_ok() && matches!(read_keyring(user), KeyringRead::Found(ref p) if *p == pw) {
          remove_fallback_file(fallback);
        }
      }
      return Ok(Some(pw));
    }
    KeyringRead::Unavailable(e) => {
      log::warn!("keyring 读取失败，尝试回退文件: {e}");
    }
  }
  read_fallback_file(fallback)
}

fn set_password_for_user(app: &AppHandle, user: &str, fallback: &PathBuf, password: &str) -> Result<(), String> {
  let password = password.trim();

  if password.is_empty() {
    // 清空：钥匙串与回退文件两边都删
    let mut keyring_err: Option<String> = None;
    match entry_for_user(user) {
      Ok(entry) => match entry.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => {}
        Err(e) => keyring_err = Some(format!("删除 Apple ID 密码失败: {e}")),
      },
      Err(e) => keyring_err = Some(e),
    }
    write_fallback_file(fallback, "")?;
    if get_password_for_user(app, user, fallback)?.is_some() {
      let hint = keyring_err
        .map(|e| format!("（钥匙串: {e}）"))
        .unwrap_or_default();
      return Err(format!("清空密码后仍能读到旧值{hint}"));
    }
    return Ok(());
  }

  let keyring_err: Option<String> = match entry_for_user(user) {
    Ok(entry) => entry
      .set_password(password)
      .err()
      .map(|e| format!("写入 Apple ID 密码失败: {e}")),
    Err(e) => Some(e),
  };

  // 只有回读确认钥匙串里就是这个密码，才不保留明文回退；否则写回退文件兜底
  let keyring_holds = keyring_err.is_none()
    && matches!(read_keyring(user), KeyringRead::Found(ref p) if p == password);
  if keyring_holds {
    write_fallback_file(fallback, "")?;
  } else {
    write_fallback_file(fallback, password)?;
  }

  let stored = get_password_for_user(app, user, fallback)?;
  if stored.as_deref() != Some(password) {
    let hint = keyring_err
      .map(|e| format!("（钥匙串: {e}）"))
      .unwrap_or_default();
    return Err(format!("密码写入后无法读回{hint}"));
  }
  if !keyring_holds {
    if let Some(e) = keyring_err {
      log::warn!("密码已写入回退文件，钥匙串不可用: {e}");
    }
  }

  Ok(())
}

fn keyring_user_for_apple_id(apple_id: &str) -> String {
  apple_id_session_stem(apple_id)
}

fn read_account_slot(app: &AppHandle, apple_id: &str) -> Result<Option<String>, String> {
  let user = keyring_user_for_apple_id(apple_id);
  let fallback = fallback_path_for_stem(app, &user)?;
  get_password_for_user(app, &user, &fallback)
}

/// 指定账号是否已配置非空密码（须 remember 开启）
pub fn has_password_for_apple_id(app: &AppHandle, apple_id: &str) -> Result<bool, String> {
  let apple_id = apple_id.trim();
  if apple_id.is_empty() {
    return Ok(false);
  }
  if !remember_enabled_for(app, apple_id)? {
    return Ok(false);
  }
  Ok(read_account_slot(app, apple_id)?.is_some())
}

/// 读取某账号密码；未记住或未设置时返回 None
pub fn get_password(app: &AppHandle, apple_id: &str) -> Result<Option<String>, String> {
  let apple_id = apple_id.trim();
  if apple_id.is_empty() {
    return Ok(None);
  }
  if !remember_enabled_for(app, apple_id)? {
    return Ok(None);
  }
  read_account_slot(app, apple_id)
}

/// 写入或清空某账号密码（空字符串时删除）
pub fn set_password(app: &AppHandle, apple_id: &str, password: &str) -> Result<(), String> {
  let apple_id = apple_id.trim();
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".into());
  }
  let user = keyring_user_for_apple_id(apple_id);
  let fallback = fallback_path_for_stem(app, &user)?;
  set_password_for_user(app, &user, &fallback, password)
}

/// 删除某账号密码槽（取消「记住我」时）
pub fn delete_password(app: &AppHandle, apple_id: &str) -> Result<(), String> {
  set_password(app, apple_id, "")
}

#[cfg(test)]
mod tests {
  use super::*;

  fn temp_fallback(tag: &str) -> PathBuf {
    let nanos = std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    std::env::temp_dir().join(format!("keyring_fallback_{tag}_{nanos}.local"))
  }

  #[test]
  fn fallback_file_roundtrip_and_clear() {
    let path = temp_fallback("roundtrip");
    assert_eq!(read_fallback_file(&path).expect("read missing"), None);
    write_fallback_file(&path, "pw-1").expect("write");
    assert_eq!(read_fallback_file(&path).expect("read").as_deref(), Some("pw-1"));
    // 清空（写入空串）会删除回退文件
    write_fallback_file(&path, "").expect("clear");
    assert!(!path.exists());
    remove_fallback_file(&path);
    assert_eq!(read_fallback_file(&path).expect("read cleared"), None);
  }
}
