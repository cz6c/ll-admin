//! 主目录本机库 `<appData>/app.db`
//! 职责：`settings` 键值表存托盘/自启/相册根；`icloud_user` 按 Apple ID 存账号资料与同步开关
//! @note 登录过的账号无论是否勾选「记住我」都写入 `icloud_user`；该开关只决定钥匙串是否保存密码
//! 适用：应用设置、相册根、iCloud 登录名册与同步页账号设置
//! @note `media.db` 与 `state.db` 只保留资源数据；旧 JSON 与这两库里的设置表导入成功后删除

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use rusqlite::{params, Connection, OptionalExtension};
use tauri::{AppHandle, Manager};

const DB_FILE: &str = "app.db";
const MIGRATED_KEY: &str = "legacy_imported";

/// 关闭窗口时隐藏到托盘
pub const KEY_MINIMIZE_TO_TRAY: &str = "minimizeToTrayOnClose";
/// 随系统开机启动
pub const KEY_AUTOSTART: &str = "autostart";
/// 相册根目录
pub const KEY_ROOT_DIR: &str = "rootDir";

/// 一个 Apple ID 的本机记录（不含密码）
#[derive(Debug, Clone)]
pub struct IcloudUserRow {
  /// 明文 Apple ID；比较时忽略大小写
  pub apple_id: String,
  /// 为 true 时才把密码写入该账号钥匙串槽；为 false 仍保留本行账号资料
  pub remember_password: bool,
  /// 最近一次作为当前账号或登录成功的 Unix 秒；最大的一行即当前账号
  pub last_used_at: i64,
  /// 为 true 时 catalog 合并 Hidden 相册
  pub sync_hidden_album: bool,
  /// 为 true 时 catalog 合并 Shared Photo Library
  pub sync_shared_library: bool,
  /// 为 true 时共享图库仅下载本人贡献
  pub sync_shared_only_own_contributions: bool,
  /// 本账号 CloudKit user recordName；catalog 成功后写入
  pub cloudkit_user_record_id: Option<String>,
}

/// 应用数据根目录
pub fn app_data_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base)
}

/// 打开主目录库；首次打开时从旧 JSON 或资源库里的设置表导入
pub fn open(app: &AppHandle) -> Result<Connection, String> {
  let base = app_data_dir(app)?;
  let path = base.join(DB_FILE);
  let conn = Connection::open(&path).map_err(|e| format!("打开本机库失败: {e}"))?;
  conn
    .busy_timeout(Duration::from_secs(5))
    .map_err(|e| format!("设置本机库 busy_timeout 失败: {e}"))?;
  let mode: String = conn
    .query_row("PRAGMA journal_mode", [], |row| row.get(0))
    .map_err(|e| format!("读取本机库 journal_mode 失败: {e}"))?;
  if !mode.eq_ignore_ascii_case("wal") {
    conn
      .execute_batch("PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL;")
      .map_err(|e| format!("设置本机库 WAL 失败: {e}"))?;
  }
  ensure_schema(&conn)?;
  migrate_legacy(&base, &conn)?;
  Ok(conn)
}

fn ensure_schema(conn: &Connection) -> Result<(), String> {
  conn
    .execute_batch(
      "
      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS icloud_user (
        apple_id TEXT PRIMARY KEY COLLATE NOCASE NOT NULL,
        remember_password INTEGER NOT NULL DEFAULT 0,
        last_used_at INTEGER NOT NULL DEFAULT 0,
        sync_hidden_album INTEGER NOT NULL DEFAULT 0,
        sync_shared_library INTEGER NOT NULL DEFAULT 0,
        sync_shared_only_own_contributions INTEGER NOT NULL DEFAULT 0,
        cloudkit_user_record_id TEXT
      );
      CREATE TABLE IF NOT EXISTS store_meta (
        key TEXT PRIMARY KEY NOT NULL,
        value TEXT NOT NULL
      );
      ",
    )
    .map_err(|e| format!("创建本机库表失败: {e}"))
}

fn meta_value(conn: &Connection, key: &str) -> Result<Option<String>, String> {
  conn
    .query_row(
      "SELECT value FROM store_meta WHERE key = ?1",
      params![key],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("读取本机库标记失败: {e}"))
}

fn set_meta(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
  conn
    .execute(
      "INSERT INTO store_meta (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      params![key, value],
    )
    .map_err(|e| format!("写入本机库标记失败: {e}"))?;
  Ok(())
}

/// 读取键值；不存在返回 None
pub fn get_setting(conn: &Connection, key: &str) -> Result<Option<String>, String> {
  conn
    .query_row(
      "SELECT value FROM settings WHERE key = ?1",
      params![key],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("读取设置 {key} 失败: {e}"))
}

/// 写入键值
pub fn put_setting(conn: &Connection, key: &str, value: &str) -> Result<(), String> {
  conn
    .execute(
      "INSERT INTO settings (key, value) VALUES (?1, ?2)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      params![key, value],
    )
    .map_err(|e| format!("写入设置 {key} 失败: {e}"))?;
  Ok(())
}

fn bool_text(value: bool) -> &'static str {
  if value {
    "1"
  } else {
    "0"
  }
}

fn parse_bool(raw: &str) -> bool {
  raw == "1" || raw.eq_ignore_ascii_case("true")
}

fn table_exists(conn: &Connection, table: &str) -> Result<bool, String> {
  let exists: bool = conn
    .query_row(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?1",
      params![table],
      |_| Ok(true),
    )
    .optional()
    .map_err(|e| format!("探测表 {table} 失败: {e}"))?
    .unwrap_or(false);
  Ok(exists)
}

fn remove_file_if_exists(path: &Path, label: &str) -> Result<(), String> {
  match fs::remove_file(path) {
    Ok(()) => Ok(()),
    Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
    Err(e) => Err(format!("删除旧{label}失败: {e}")),
  }
}

/// 旧配置只导入一次。已标记完成时仍清掉残留 JSON，避免两套数据并存
fn migrate_legacy(base: &Path, conn: &Connection) -> Result<(), String> {
  if meta_value(conn, MIGRATED_KEY)?.as_deref() == Some("1") {
    // 已导入后仍扫一眼 JSON，防止用户把旧文件拷回来形成两套配置
    remove_legacy_json_files(base)?;
    return Ok(());
  }

  import_app_settings(base, conn)?;
  import_album_settings(base, conn)?;
  import_icloud_users(base, conn)?;
  set_meta(conn, MIGRATED_KEY, "1")?;
  remove_legacy_json_files(base)?;
  drop_resource_setting_tables(base)?;
  Ok(())
}

fn remove_legacy_json_files(base: &Path) -> Result<(), String> {
  remove_file_if_exists(&base.join("app-settings.json"), "应用设置")?;
  remove_file_if_exists(&base.join("album").join("settings.json"), "相册设置")?;
  remove_file_if_exists(&base.join("icloud-sync").join("settings.json"), "iCloud 设置")?;
  remove_file_if_exists(&base.join("icloud-sync").join("accountBook.json"), "账号名册")?;
  Ok(())
}

fn import_app_settings(base: &Path, conn: &Connection) -> Result<(), String> {
  if get_setting(conn, KEY_MINIMIZE_TO_TRAY)?.is_some() {
    return Ok(());
  }
  let json_path = base.join("app-settings.json");
  if json_path.is_file() {
    let raw = fs::read_to_string(&json_path).map_err(|e| format!("读取应用设置失败: {e}"))?;
    let value: serde_json::Value =
      serde_json::from_str(&raw).map_err(|e| format!("解析应用设置失败: {e}"))?;
    let minimize = value
      .get("minimizeToTrayOnClose")
      .and_then(|v| v.as_bool())
      .unwrap_or(true);
    let autostart = value
      .get("autostart")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    put_setting(conn, KEY_MINIMIZE_TO_TRAY, bool_text(minimize))?;
    put_setting(conn, KEY_AUTOSTART, bool_text(autostart))?;
    return Ok(());
  }
  if let Some(media) = open_existing_db(&base.join("album").join("media.db"))? {
    if table_exists(&media, "app_settings")? {
      let row: Option<(i64, i64)> = media
        .query_row(
          "SELECT minimize_to_tray_on_close, autostart FROM app_settings WHERE id = 1",
          [],
          |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(|e| format!("读取旧应用设置表失败: {e}"))?;
      if let Some((minimize, autostart)) = row {
        put_setting(conn, KEY_MINIMIZE_TO_TRAY, bool_text(minimize != 0))?;
        put_setting(conn, KEY_AUTOSTART, bool_text(autostart != 0))?;
      }
    }
  }
  Ok(())
}

fn import_album_settings(base: &Path, conn: &Connection) -> Result<(), String> {
  if get_setting(conn, KEY_ROOT_DIR)?.is_some() {
    return Ok(());
  }
  let json_path = base.join("album").join("settings.json");
  if json_path.is_file() {
    let raw = fs::read_to_string(&json_path).map_err(|e| format!("读取相册设置失败: {e}"))?;
    let value: serde_json::Value =
      serde_json::from_str(&raw).map_err(|e| format!("解析相册设置失败: {e}"))?;
    let root = value
      .get("rootDir")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .to_string();
    put_setting(conn, KEY_ROOT_DIR, &root)?;
    return Ok(());
  }
  if let Some(media) = open_existing_db(&base.join("album").join("media.db"))? {
    if table_exists(&media, "album_settings")? {
      let root: Option<String> = media
        .query_row(
          "SELECT root_dir FROM album_settings WHERE id = 1",
          [],
          |row| row.get(0),
        )
        .optional()
        .map_err(|e| format!("读取旧相册设置表失败: {e}"))?;
      if let Some(root) = root {
        put_setting(conn, KEY_ROOT_DIR, &root)?;
      }
    }
  }
  Ok(())
}

fn import_icloud_users(base: &Path, conn: &Connection) -> Result<(), String> {
  let count: i64 = conn
    .query_row("SELECT COUNT(*) FROM icloud_user", [], |row| row.get(0))
    .map_err(|e| format!("读取用户表失败: {e}"))?;
  if count > 0 {
    return Ok(());
  }

  let mut current_apple_id = String::new();
  let mut current_remember = false;
  let mut sync_hidden = false;
  let mut sync_shared = false;
  let mut sync_own = false;
  let mut cloudkit: Option<String> = None;

  let settings_json = base.join("icloud-sync").join("settings.json");
  if settings_json.is_file() {
    let raw = fs::read_to_string(&settings_json).map_err(|e| format!("读取 iCloud 设置失败: {e}"))?;
    let value: serde_json::Value =
      serde_json::from_str(&raw).map_err(|e| format!("解析 iCloud 设置失败: {e}"))?;
    current_apple_id = value
      .get("appleId")
      .and_then(|v| v.as_str())
      .unwrap_or("")
      .trim()
      .to_string();
    current_remember = value
      .get("rememberPassword")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    sync_hidden = value
      .get("syncHiddenAlbum")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    sync_shared = value
      .get("syncSharedLibrary")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    sync_own = value
      .get("syncSharedOnlyOwnContributions")
      .and_then(|v| v.as_bool())
      .unwrap_or(false);
    cloudkit = value
      .get("cloudkitUserRecordId")
      .and_then(|v| v.as_str())
      .map(str::trim)
      .filter(|s| !s.is_empty())
      .map(str::to_string);
  } else if let Some(state) = open_existing_db(&base.join("icloud-sync").join("state.db"))? {
    if table_exists(&state, "icloud_settings")? {
      let row = state
        .query_row(
          "SELECT apple_id, remember_password, sync_hidden_album, sync_shared_library,
                  sync_shared_only_own_contributions, cloudkit_user_record_id
           FROM icloud_settings WHERE id = 1",
          [],
          |row| {
            Ok((
              row.get::<_, String>(0)?,
              row.get::<_, i64>(1)?,
              row.get::<_, i64>(2)?,
              row.get::<_, i64>(3)?,
              row.get::<_, i64>(4)?,
              row.get::<_, Option<String>>(5)?,
            ))
          },
        )
        .optional()
        .map_err(|e| format!("读取旧 iCloud 设置表失败: {e}"))?;
      if let Some((apple_id, remember, hidden, shared, own, record)) = row {
        current_apple_id = apple_id.trim().to_string();
        current_remember = remember != 0;
        sync_hidden = hidden != 0;
        sync_shared = shared != 0;
        sync_own = own != 0;
        cloudkit = record.filter(|s| !s.trim().is_empty());
      }
    }
  }

  let mut imported_ids: Vec<String> = Vec::new();
  let book_json = base.join("icloud-sync").join("accountBook.json");
  if book_json.is_file() {
    let raw = fs::read_to_string(&book_json).map_err(|e| format!("读取账号名册失败: {e}"))?;
    let value: serde_json::Value =
      serde_json::from_str(&raw).map_err(|e| format!("解析账号名册失败: {e}"))?;
    if let Some(accounts) = value.get("accounts").and_then(|v| v.as_array()) {
      for item in accounts {
        let apple_id = item
          .get("appleId")
          .and_then(|v| v.as_str())
          .unwrap_or("")
          .trim()
          .to_string();
        if apple_id.is_empty() {
          continue;
        }
        let remember = item
          .get("rememberPassword")
          .and_then(|v| v.as_bool())
          .unwrap_or(false);
        let last_used = item.get("lastUsedAt").and_then(|v| v.as_i64()).unwrap_or(0);
        let is_current = apple_id.eq_ignore_ascii_case(&current_apple_id);
        // 旧同步开关只有一份，只写到当时的当前账号；其它账号用默认关闭
        upsert_user(
          conn,
          &IcloudUserRow {
            apple_id: apple_id.clone(),
            remember_password: remember,
            last_used_at: last_used,
            sync_hidden_album: is_current && sync_hidden,
            sync_shared_library: is_current && sync_shared,
            sync_shared_only_own_contributions: is_current && sync_own,
            cloudkit_user_record_id: if is_current { cloudkit.clone() } else { None },
          },
        )?;
        imported_ids.push(apple_id);
      }
    }
  } else if let Some(state) = open_existing_db(&base.join("icloud-sync").join("state.db"))? {
    if table_exists(&state, "account_book")? {
      let mut stmt = state
        .prepare("SELECT apple_id, remember_password, last_used_at FROM account_book")
        .map_err(|e| format!("读取旧账号名册表失败: {e}"))?;
      let rows = stmt
        .query_map([], |row| {
          Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
          ))
        })
        .map_err(|e| format!("读取旧账号名册表失败: {e}"))?;
      for row in rows {
        let (apple_id, remember, last_used) =
          row.map_err(|e| format!("读取旧账号名册表失败: {e}"))?;
        let is_current = apple_id.eq_ignore_ascii_case(&current_apple_id);
        upsert_user(
          conn,
          &IcloudUserRow {
            apple_id: apple_id.clone(),
            remember_password: remember != 0,
            last_used_at: last_used,
            sync_hidden_album: is_current && sync_hidden,
            sync_shared_library: is_current && sync_shared,
            sync_shared_only_own_contributions: is_current && sync_own,
            cloudkit_user_record_id: if is_current { cloudkit.clone() } else { None },
          },
        )?;
        imported_ids.push(apple_id);
      }
    }
  }

  if !current_apple_id.is_empty()
    && !imported_ids
      .iter()
      .any(|id| id.eq_ignore_ascii_case(&current_apple_id))
  {
    upsert_user(
      conn,
      &IcloudUserRow {
        apple_id: current_apple_id.clone(),
        remember_password: current_remember,
        last_used_at: 0,
        sync_hidden_album: sync_hidden,
        sync_shared_library: sync_shared,
        sync_shared_only_own_contributions: sync_own,
        cloudkit_user_record_id: cloudkit,
      },
    )?;
  }
  // 旧 settings 的 appleId 才是当前账号；名册里可能另有更晚的 last_used_at
  if !current_apple_id.is_empty() {
    if let Some(mut user) = find_user(conn, &current_apple_id)? {
      let max_used: i64 = conn
        .query_row(
          "SELECT COALESCE(MAX(last_used_at), 0) FROM icloud_user",
          [],
          |row| row.get(0),
        )
        .map_err(|e| format!("读取最近使用时间失败: {e}"))?;
      user.last_used_at = max_used.saturating_add(1);
      upsert_user(conn, &user)?;
    }
  }
  Ok(())
}

fn open_existing_db(path: &Path) -> Result<Option<Connection>, String> {
  if !path.is_file() {
    return Ok(None);
  }
  let conn = Connection::open(path).map_err(|e| format!("打开旧库失败: {e}"))?;
  Ok(Some(conn))
}

/// 资源库不再保存设置表；导入完成后删掉上一版误建的表
fn drop_resource_setting_tables(base: &Path) -> Result<(), String> {
  if let Some(media) = open_existing_db(&base.join("album").join("media.db"))? {
    media
      .execute_batch("DROP TABLE IF EXISTS app_settings; DROP TABLE IF EXISTS album_settings;")
      .map_err(|e| format!("清理相册库设置表失败: {e}"))?;
  }
  if let Some(state) = open_existing_db(&base.join("icloud-sync").join("state.db"))? {
    state
      .execute_batch(
        "DROP TABLE IF EXISTS icloud_settings;
         DROP TABLE IF EXISTS account_book;
         DROP TABLE IF EXISTS icloud_meta;",
      )
      .map_err(|e| format!("清理同步库设置表失败: {e}"))?;
  }
  Ok(())
}

fn map_user_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<IcloudUserRow> {
  Ok(IcloudUserRow {
    apple_id: row.get(0)?,
    remember_password: row.get::<_, i64>(1)? != 0,
    last_used_at: row.get(2)?,
    sync_hidden_album: row.get::<_, i64>(3)? != 0,
    sync_shared_library: row.get::<_, i64>(4)? != 0,
    sync_shared_only_own_contributions: row.get::<_, i64>(5)? != 0,
    cloudkit_user_record_id: row.get(6)?,
  })
}

/// 按最近使用排序读取全部账号
pub fn list_users(conn: &Connection) -> Result<Vec<IcloudUserRow>, String> {
  let mut stmt = conn
    .prepare(
      "SELECT apple_id, remember_password, last_used_at, sync_hidden_album, sync_shared_library,
              sync_shared_only_own_contributions, cloudkit_user_record_id
       FROM icloud_user ORDER BY last_used_at DESC",
    )
    .map_err(|e| format!("读取用户表失败: {e}"))?;
  let rows = stmt
    .query_map([], map_user_row)
    .map_err(|e| format!("读取用户表失败: {e}"))?;
  let mut users = Vec::new();
  for row in rows {
    users.push(row.map_err(|e| format!("读取用户表失败: {e}"))?);
  }
  Ok(users)
}

/// 当前账号：最近使用的一行
pub fn current_user(conn: &Connection) -> Result<Option<IcloudUserRow>, String> {
  conn
    .query_row(
      "SELECT apple_id, remember_password, last_used_at, sync_hidden_album, sync_shared_library,
              sync_shared_only_own_contributions, cloudkit_user_record_id
       FROM icloud_user ORDER BY last_used_at DESC, apple_id ASC LIMIT 1",
      [],
      map_user_row,
    )
    .optional()
    .map_err(|e| format!("读取当前账号失败: {e}"))
}

/// 按 Apple ID 读取账号，比较时忽略大小写
pub fn find_user(conn: &Connection, apple_id: &str) -> Result<Option<IcloudUserRow>, String> {
  let want = apple_id.trim();
  if want.is_empty() {
    return Ok(None);
  }
  let users = list_users(conn)?;
  Ok(users.into_iter().find(|u| u.apple_id.eq_ignore_ascii_case(want)))
}

/// 写入或覆盖一整行账号
/// @note 已存在时保留库里的 Apple ID 原文，避免大小写不同再插一行
pub fn upsert_user(conn: &Connection, user: &IcloudUserRow) -> Result<(), String> {
  let apple_id = find_user(conn, &user.apple_id)?
    .map(|existing| existing.apple_id)
    .unwrap_or_else(|| user.apple_id.trim().to_string());
  if apple_id.is_empty() {
    return Err("Apple ID 不能为空".into());
  }
  conn
    .execute(
      "INSERT INTO icloud_user (
         apple_id, remember_password, last_used_at, sync_hidden_album, sync_shared_library,
         sync_shared_only_own_contributions, cloudkit_user_record_id
       ) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)
       ON CONFLICT(apple_id) DO UPDATE SET
         remember_password = excluded.remember_password,
         last_used_at = excluded.last_used_at,
         sync_hidden_album = excluded.sync_hidden_album,
         sync_shared_library = excluded.sync_shared_library,
         sync_shared_only_own_contributions = excluded.sync_shared_only_own_contributions,
         cloudkit_user_record_id = excluded.cloudkit_user_record_id",
      params![
        apple_id,
        i64::from(user.remember_password),
        user.last_used_at,
        i64::from(user.sync_hidden_album),
        i64::from(user.sync_shared_library),
        i64::from(user.sync_shared_only_own_contributions),
        user.cloudkit_user_record_id,
      ],
    )
    .map_err(|e| format!("写入用户表失败: {e}"))?;
  Ok(())
}

/// 删除超出名册上限的最旧账号
pub fn delete_user(conn: &Connection, apple_id: &str) -> Result<(), String> {
  conn
    .execute(
      "DELETE FROM icloud_user WHERE apple_id = ?1",
      params![apple_id],
    )
    .map_err(|e| format!("删除账号失败: {e}"))?;
  Ok(())
}

/// 读取布尔键；缺失时用默认值
pub fn get_bool_setting(conn: &Connection, key: &str, default: bool) -> Result<bool, String> {
  Ok(match get_setting(conn, key)? {
    Some(raw) => parse_bool(&raw),
    None => default,
  })
}

/// 写入布尔键
pub fn put_bool_setting(conn: &Connection, key: &str, value: bool) -> Result<(), String> {
  put_setting(conn, key, bool_text(value))
}
