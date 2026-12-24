//! iCloud 登录账号名册（非敏感）
//! 职责：曾用 Apple ID 列表、按账号「记住我」与同步开关；供登录面板输入建议
//! 适用：与 keyring_store 按账号分槽配合；密码不进本表
//! @note 落在主目录 `app.db` 的 `icloud_user`。登录成功即写入账号行，与是否勾选「记住我」无关；未勾选只删该号钥匙串密码

use chrono::Utc;
use serde::{Deserialize, Serialize};
use tauri::AppHandle;

use super::settings::load_settings;
use crate::local_store;

/// 名册上限；超出时按 last_used_at 淘汰最旧项
const MAX_ACCOUNTS: usize = 10;

/// 单条账号记录（明文 Apple ID）
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AccountBookEntry {
  /// 明文 Apple ID
  pub apple_id: String,
  /// 该账号是否把密码留在钥匙串；账号行本身始终保留
  pub remember_password: bool,
  /// 最近使用时间（Unix 秒）
  pub last_used_at: i64,
}

fn normalize_apple_id(apple_id: &str) -> String {
  apple_id.trim().to_string()
}

fn entry_from_user(user: &local_store::IcloudUserRow) -> AccountBookEntry {
  AccountBookEntry {
    apple_id: user.apple_id.clone(),
    remember_password: user.remember_password,
    last_used_at: user.last_used_at,
  }
}

/// 读取名册，按最近使用排序
pub fn load_accounts(app: &AppHandle) -> Result<Vec<AccountBookEntry>, String> {
  let conn = local_store::open(app)?;
  Ok(
    local_store::list_users(&conn)?
      .iter()
      .map(entry_from_user)
      .collect(),
  )
}

/// 登录成功或更新「记住我」后 upsert；超出上限淘汰最旧。同步开关保持该账号原值
/// @note 未勾选「记住我」也写入本行；调用方随后只删除该号钥匙串密码
pub fn upsert_account(
  app: &AppHandle,
  apple_id: &str,
  remember_password: bool,
) -> Result<Vec<AccountBookEntry>, String> {
  let apple_id = normalize_apple_id(apple_id);
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".into());
  }
  let conn = local_store::open(app)?;
  let mut row = local_store::find_user(&conn, &apple_id)?.unwrap_or(local_store::IcloudUserRow {
    apple_id: apple_id.clone(),
    remember_password: false,
    last_used_at: 0,
    sync_hidden_album: false,
    sync_shared_library: false,
    sync_shared_only_own_contributions: false,
    cloudkit_user_record_id: None,
  });
  row.remember_password = remember_password;
  row.last_used_at = Utc::now().timestamp();
  local_store::upsert_user(&conn, &row)?;

  let mut users = local_store::list_users(&conn)?;
  if users.len() > MAX_ACCOUNTS {
    for stale in users.drain(MAX_ACCOUNTS..) {
      local_store::delete_user(&conn, &stale.apple_id)?;
    }
  }
  load_accounts(app)
}

/// 名册是否对该账号启用记住密码
pub fn remember_enabled_for(app: &AppHandle, apple_id: &str) -> Result<bool, String> {
  let apple_id = normalize_apple_id(apple_id);
  if apple_id.is_empty() {
    return Ok(false);
  }
  let conn = local_store::open(app)?;
  Ok(
    local_store::find_user(&conn, &apple_id)?
      .map(|user| user.remember_password)
      .unwrap_or(false),
  )
}

/// 登录面板下拉：名册按最近使用排序；当前号若不在表中则补一条仅供展示
pub fn list_accounts_for_ui(app: &AppHandle) -> Result<Vec<AccountBookEntry>, String> {
  let mut accounts = load_accounts(app)?;
  let settings = load_settings(app)?;
  let current = settings.apple_id.trim();
  if !current.is_empty()
    && !accounts
      .iter()
      .any(|entry| entry.apple_id.eq_ignore_ascii_case(current))
  {
    accounts.push(AccountBookEntry {
      apple_id: current.to_string(),
      remember_password: settings.remember_password,
      last_used_at: 0,
    });
  }
  accounts.sort_by(|a, b| b.last_used_at.cmp(&a.last_used_at));
  Ok(accounts)
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn truncate_keeps_newest() {
    let mut accounts = Vec::new();
    for i in 0..12 {
      accounts.push(AccountBookEntry {
        apple_id: format!("u{i}@test.com"),
        remember_password: false,
        last_used_at: i as i64,
      });
    }
    accounts.sort_by(|a, b| b.last_used_at.cmp(&a.last_used_at));
    accounts.truncate(MAX_ACCOUNTS);
    assert_eq!(accounts.len(), MAX_ACCOUNTS);
    assert_eq!(accounts[0].apple_id, "u11@test.com");
  }
}
