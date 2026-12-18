//! iCloud 同步 — 跨 job 云资产查询
//! 职责：抽屉 load_assets、cloud_state 汇总（含 download_failed 派生计数）
//! 适用：P1b 云管理列表；不写入 cloud_state

use std::path::Path;

use rusqlite::{params, Connection, OptionalExtension};

use super::db::{open_db, state_db_path};
use super::settings::load_settings;
use super::types::{
  CloudState, IcloudSyncCloudStateSummary, IcloudSyncLoadAssetsResult, SyncAssetRow,
};
use tauri::AppHandle;

fn derive_display_state(cloud_state: CloudState) -> String {
  cloud_state.as_str().to_string()
}

/// dest_path 非空且磁盘上仍是文件 → 本地仍在（列表派生，不写库）
fn dest_path_file_present(dest_path: Option<&str>) -> bool {
  let Some(p) = dest_path.map(str::trim).filter(|s| !s.is_empty()) else {
    return false;
  };
  Path::new(p).is_file()
}

/// Live Photo 列表：有 still 时不返回 mov（DB 仍两行；删云仍 expand 成对）
const LIVE_MOV_LIST_HIDDEN: &str = r#"NOT (
  part = 'mov'
  AND EXISTS (
    SELECT 1 FROM assets s
    WHERE s.apple_id = assets.apple_id
      AND s.asset_id = assets.asset_id
      AND s.part = 'still'
  )
)"#;

fn push_cloud_list_where(parts: &mut Vec<String>) {
  parts.push(LIVE_MOV_LIST_HIDDEN.to_string());
}

/// 按设置过滤 catalog scope（未开启的 scope 不出现在列表/汇总）
fn push_sync_scope_filter(parts: &mut Vec<String>, sync_hidden: bool, sync_shared: bool) {
  parts.push(super::db::catalog_sync_scopes_sql(sync_hidden, sync_shared));
}

/// 文件名模糊：`original_filename` 大小写不敏感子串；空串不加条件
fn push_filename_keyword(parts: &mut Vec<String>, keyword: Option<&str>) -> Option<String> {
  let kw = keyword.map(str::trim).filter(|s| !s.is_empty())?;
  parts.push("instr(lower(original_filename), lower(?)) > 0".to_string());
  Some(kw.to_string())
}

/// catalog 常给 still/mov 同一 filename；列表展示 mov 时用云端原名或从 still 推导 .MOV
fn derive_live_mov_filename(still_filename: &str) -> String {
  let stem = Path::new(still_filename)
    .file_stem()
    .and_then(|s| s.to_str())
    .unwrap_or(still_filename);
  format!("{stem}.MOV")
}

fn resolve_live_mov_display_filename(still_filename: &str, mov_original: &str) -> String {
  if !mov_original.is_empty() && mov_original != still_filename {
    return mov_original.to_string();
  }
  // 不用 dest_path basename：落盘名为 {unix}_{id16}.ext，仅用于本地路径
  derive_live_mov_filename(still_filename)
}

/// still 行附带 mov 配对元数据（文件名 + job 内 download_status）
fn enrich_live_pair_meta(
  conn: &Connection,
  apple_id: &str,
  row: &mut SyncAssetRow,
) -> Result<(), String> {
  row.live_mov_filename = None;
  row.live_mov_download_status = None;
  if row.part != "still" {
    return Ok(());
  }

  let mov_row: Option<(String, Option<String>, Option<String>)> = conn
    .query_row(
      r#"
      SELECT original_filename, dest_path, download_status
      FROM assets
      WHERE apple_id = ?1 AND asset_id = ?2 AND part = 'mov'
      LIMIT 1
      "#,
      params![apple_id, row.asset_id],
      |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
    )
    .optional()
    .map_err(|e| format!("读取 live mov 配对失败: {e}"))?;

  if let Some((mov_original, mov_dest, mov_download)) = mov_row {
    row.live_mov_filename = Some(resolve_live_mov_display_filename(
      &row.original_filename,
      &mov_original,
    ));
    row.live_mov_download_status = mov_download;
    // Live 列表一行：still/mov 任一侧文件仍在盘上即视为「本地仍在」
    if dest_path_file_present(mov_dest.as_deref()) {
      row.local_file_present = true;
    }
    return Ok(());
  }

  if row.media_kind == "live" {
    row.live_mov_filename = Some(derive_live_mov_filename(&row.original_filename));
  }
  Ok(())
}

fn cloud_display_rank(state: &str) -> u8 {
  match state {
    "cloud_only" | "modified_cloud" => 2,
    "sync_skipped" => 3,
    "synced" => 1,
    _ => 0,
  }
}

fn worse_cloud_display(a: &str, b: &str) -> String {
  if cloud_display_rank(b) > cloud_display_rank(a) {
    b.to_string()
  } else {
    a.to_string()
  }
}

/// Live 列表行：合并 still/mov 派生态（等待删云等取更「差」一侧）
fn derive_list_display_state(
  conn: &Connection,
  apple_id: &str,
  asset_id: &str,
  part: &str,
  cloud_state: CloudState,
) -> Result<String, String> {
  let still_display = derive_display_state(cloud_state);
  if part != "still" {
    return Ok(still_display);
  }
  let mov_row: Option<String> = conn
    .query_row(
      r#"
      SELECT cloud_state FROM assets
      WHERE apple_id = ?1 AND asset_id = ?2 AND part = 'mov'
      "#,
      params![apple_id, asset_id],
      |row| row.get(0),
    )
    .optional()
    .map_err(|e| format!("读取 live mov 态失败: {e}"))?;
  let Some(mov_cloud_s) = mov_row else {
    return Ok(still_display);
  };
  let mov_cloud = CloudState::parse(&mov_cloud_s).unwrap_or(CloudState::CloudOnly);
  let mov_display = derive_display_state(mov_cloud);
  Ok(worse_cloud_display(&still_display, &mov_display))
}

/// 列表日期筛选：优先 capture_at，旧行无值时回退 sort_key
const CAPTURE_DATE_SQL: &str = "COALESCE(NULLIF(trim(capture_at), ''), sort_key)";

/// YYYY-MM-DD 日期边界（对拍摄日期 ISO8601 前缀比较）
#[derive(Debug, Clone, Default)]
struct SortKeyDateFilter {
  from: Option<String>,
  to: Option<String>,
}

impl SortKeyDateFilter {
  fn parse(from: Option<&str>, to: Option<&str>) -> Self {
    fn norm(raw: Option<&str>) -> Option<String> {
      let s = raw?.trim();
      if s.is_empty() {
        return None;
      }
      if s.len() == 10 && s.as_bytes().get(4) == Some(&b'-') && s.as_bytes().get(7) == Some(&b'-') {
        Some(s.to_string())
      } else {
        None
      }
    }
    Self {
      from: norm(from),
      to: norm(to),
    }
  }

  fn push_where(&self, parts: &mut Vec<String>) {
    if self.from.is_some() {
      parts.push(format!("substr({CAPTURE_DATE_SQL}, 1, 10) >= ?"));
    }
    if self.to.is_some() {
      parts.push(format!("substr({CAPTURE_DATE_SQL}, 1, 10) <= ?"));
    }
  }

  fn push_params(&self, params: &mut Vec<Box<dyn rusqlite::ToSql>>) {
    if let Some(f) = &self.from {
      params.push(Box::new(f.clone()));
    }
    if let Some(t) = &self.to {
      params.push(Box::new(t.clone()));
    }
  }
}

type CloudListRowRaw = (
  String,
  String,
  String,
  Option<String>,
  Option<String>,
  Option<f64>,
  Option<f64>,
  String,
  String,
  Option<String>,
  Option<String>,
  String,
  Option<String>,
  Option<i64>,
  Option<i64>,
  String,
  Option<String>,
);

fn read_cloud_list_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<CloudListRowRaw> {
  Ok((
    row.get(0)?,
    row.get(1)?,
    row.get(2)?,
    row.get(3)?,
    row.get(4)?,
    row.get(5)?,
    row.get(6)?,
    row.get(7)?,
    row.get(8)?,
    row.get(9)?,
    row.get(10)?,
    row.get(11)?,
    row.get(12)?,
    row.get(13)?,
    row.get(14)?,
    row.get::<_, Option<String>>(15)?.unwrap_or_else(|| "library".to_string()),
    row.get(16)?,
  ))
}

fn build_sync_asset_row(
  conn: &Connection,
  apple_id: &str,
  raw: CloudListRowRaw,
  check_local_file: bool,
) -> Result<SyncAssetRow, String> {
  let (
    asset_id,
    part,
    sort_key,
    capture_at,
    added_at,
    latitude,
    longitude,
    original_filename,
    media_kind,
    live_pair_id,
    dest_path,
    cloud_s,
    download_status,
    last_synced_at,
    last_catalog_at,
    catalog_scope,
    skip_reason,
  ) = raw;
  let cloud_state = CloudState::parse(&cloud_s).unwrap_or(CloudState::CloudOnly);
  let display = derive_list_display_state(conn, apple_id, &asset_id, &part, cloud_state)?;
  // 全量轻量元数据：跳过逐行 is_file，避免大图库首开/静默刷被盘 I/O 拖死；缩略图走协议懒载
  let local_file_present = if check_local_file {
    dest_path_file_present(dest_path.as_deref())
  } else {
    false
  };
  Ok(SyncAssetRow {
    asset_id,
    part,
    sort_key,
    capture_at,
    added_at,
    latitude,
    longitude,
    original_filename,
    live_mov_filename: None,
    live_mov_download_status: None,
    media_kind,
    live_pair_id,
    dest_path,
    local_file_present,
    cloud_state: display,
    download_status,
    last_synced_at,
    last_catalog_at,
    catalog_scope,
    skip_reason,
  })
}

/// 当前下载批次里 download_status=failed 的逻辑资产数（Live=1；任务结束 finalize 后归零）
fn count_download_failed(conn: &Connection, apple_id: &str) -> Result<u32, String> {
  let count: i64 = conn
    .query_row(
      r#"
      SELECT COUNT(DISTINCT a.asset_id) FROM assets a
      WHERE a.apple_id = ?1
        AND a.download_status = 'failed'
        AND a.active_job_id IS NOT NULL
      "#,
      params![apple_id],
      |row| row.get(0),
    )
    .map_err(|e| format!("统计 sync download_failed 失败: {e}"))?;
  u32::try_from(count).map_err(|_| "download_failed 计数超出 u32".to_string())
}

/// 分页加载云注册表行（只读；download_failed 为派生态）
/// @param check_local_file false=全量轻量元数据（跳过 is_file；limit 上限放宽）
pub fn load_sync_assets(
  conn: &Connection,
  apple_id: &str,
  offset: u32,
  limit: u32,
  cloud_state_filter: Option<&str>,
  date_from: Option<&str>,
  date_to: Option<&str>,
  filename_keyword: Option<&str>,
  sync_hidden: bool,
  sync_shared: bool,
  check_local_file: bool,
) -> Result<IcloudSyncLoadAssetsResult, String> {
  let date_filter = SortKeyDateFilter::parse(date_from, date_to);
  let filter = cloud_state_filter
    .map(str::trim)
    .filter(|s| !s.is_empty() && *s != "all")
    .map(|s| if s == "modified_cloud" { "cloud_only" } else { s });
  if filter == Some("download_failed") {
    return load_sync_assets_download_failed(
      conn,
      apple_id,
      offset,
      limit,
      &date_filter,
      filename_keyword,
      sync_hidden,
      sync_shared,
      check_local_file,
    );
  }

  // 轻量全量：单次最多 2000；带盘检仍 200，避免首屏卡顿
  let max_lim = if check_local_file { 200 } else { 2000 };
  let lim = i64::from(limit.clamp(1, max_lim));
  let off = i64::from(offset);

  let mut where_parts = vec!["apple_id = ?".to_string()];
  if filter.is_some() {
    where_parts.push("cloud_state = ?".to_string());
  }
  date_filter.push_where(&mut where_parts);
  let filename_kw = push_filename_keyword(&mut where_parts, filename_keyword);
  push_sync_scope_filter(&mut where_parts, sync_hidden, sync_shared);
  push_cloud_list_where(&mut where_parts);
  let where_clause = where_parts.join(" AND ");

  let count_sql = format!("SELECT COUNT(*) FROM assets WHERE {where_clause}");
  let list_sql = format!(
    r#"
    SELECT asset_id, part, sort_key, capture_at, added_at, latitude, longitude,
           original_filename, media_kind, live_pair_id,
           dest_path, cloud_state, download_status, last_synced_at, last_catalog_at,
           catalog_scope, skip_reason
    FROM assets
    WHERE {where_clause}
    ORDER BY {CAPTURE_DATE_SQL} DESC,
             CASE part WHEN 'still' THEN 0 WHEN 'mov' THEN 1 ELSE 2 END ASC
    LIMIT ? OFFSET ?
    "#
  );

  let mut count_params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(apple_id.to_string())];
  if let Some(st) = filter {
    count_params.push(Box::new(st.to_string()));
  }
  date_filter.push_params(&mut count_params);
  if let Some(ref kw) = filename_kw {
    count_params.push(Box::new(kw.clone()));
  }
  let count_refs: Vec<&dyn rusqlite::ToSql> = count_params.iter().map(|p| p.as_ref()).collect();
  let total: i64 = conn
    .query_row(&count_sql, count_refs.as_slice(), |row| row.get(0))
    .map_err(|e| format!("统计云资产失败: {e}"))?;

  let mut list_params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(apple_id.to_string())];
  if let Some(st) = filter {
    list_params.push(Box::new(st.to_string()));
  }
  date_filter.push_params(&mut list_params);
  if let Some(ref kw) = filename_kw {
    list_params.push(Box::new(kw.clone()));
  }
  list_params.push(Box::new(lim));
  list_params.push(Box::new(off));
  let list_refs: Vec<&dyn rusqlite::ToSql> = list_params.iter().map(|p| p.as_ref()).collect();

  let mut stmt = conn
    .prepare(&list_sql)
    .map_err(|e| format!("准备云资产列表失败: {e}"))?;
  let rows = stmt
    .query_map(list_refs.as_slice(), read_cloud_list_row)
    .map_err(|e| format!("查询云资产列表失败: {e}"))?;

  let mut items = Vec::new();
  for row in rows {
    let raw = row.map_err(|e| format!("解析云资产行失败: {e}"))?;
    items.push(build_sync_asset_row(conn, apple_id, raw, check_local_file)?);
  }

  for item in &mut items {
    enrich_live_pair_meta(conn, apple_id, item)?;
  }

  Ok(IcloudSyncLoadAssetsResult {
    items,
    total: u32::try_from(total).map_err(|_| "云资产总数超出 u32".to_string())?,
  })
}

/// download_failed 筛选：active_job_id 仍绑着且 download_status=failed（任务结束 finalize 后归零）
fn load_sync_assets_download_failed(
  conn: &Connection,
  apple_id: &str,
  offset: u32,
  limit: u32,
  date_filter: &SortKeyDateFilter,
  filename_keyword: Option<&str>,
  sync_hidden: bool,
  sync_shared: bool,
  check_local_file: bool,
) -> Result<IcloudSyncLoadAssetsResult, String> {
  let max_lim = if check_local_file { 200 } else { 2000 };
  let lim = i64::from(limit.clamp(1, max_lim));
  let off = i64::from(offset);

  let mut where_parts = vec![
    "apple_id = ?".to_string(),
    "download_status = 'failed'".to_string(),
    "active_job_id IS NOT NULL".to_string(),
  ];
  date_filter.push_where(&mut where_parts);
  let filename_kw = push_filename_keyword(&mut where_parts, filename_keyword);
  push_sync_scope_filter(&mut where_parts, sync_hidden, sync_shared);
  push_cloud_list_where(&mut where_parts);
  let where_clause = where_parts.join(" AND ");

  let count_sql = format!("SELECT COUNT(*) FROM assets WHERE {where_clause}");
  let list_sql = format!(
    r#"
    SELECT asset_id, part, sort_key, capture_at, added_at, latitude, longitude,
           original_filename, media_kind, live_pair_id,
           dest_path, cloud_state, download_status, last_synced_at, last_catalog_at,
           catalog_scope, skip_reason
    FROM assets
    WHERE {where_clause}
    ORDER BY {CAPTURE_DATE_SQL} DESC,
             CASE part WHEN 'still' THEN 0 WHEN 'mov' THEN 1 ELSE 2 END ASC
    LIMIT ? OFFSET ?
    "#
  );

  let mut count_params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(apple_id.to_string())];
  date_filter.push_params(&mut count_params);
  if let Some(ref kw) = filename_kw {
    count_params.push(Box::new(kw.clone()));
  }
  let count_refs: Vec<&dyn rusqlite::ToSql> = count_params.iter().map(|p| p.as_ref()).collect();
  let total: i64 = conn
    .query_row(&count_sql, count_refs.as_slice(), |row| row.get(0))
    .map_err(|e| format!("统计 sync download_failed 列表失败: {e}"))?;

  let mut list_params: Vec<Box<dyn rusqlite::ToSql>> = vec![Box::new(apple_id.to_string())];
  date_filter.push_params(&mut list_params);
  if let Some(ref kw) = filename_kw {
    list_params.push(Box::new(kw.clone()));
  }
  list_params.push(Box::new(lim));
  list_params.push(Box::new(off));
  let list_refs: Vec<&dyn rusqlite::ToSql> = list_params.iter().map(|p| p.as_ref()).collect();

  let mut stmt = conn
    .prepare(&list_sql)
    .map_err(|e| format!("准备 download_failed 列表失败: {e}"))?;
  let rows = stmt
    .query_map(list_refs.as_slice(), read_cloud_list_row)
    .map_err(|e| format!("查询 download_failed 列表失败: {e}"))?;

  let mut items = Vec::new();
  for row in rows {
    let raw = row.map_err(|e| format!("解析 download_failed 行失败: {e}"))?;
    items.push(build_sync_asset_row(conn, apple_id, raw, check_local_file)?);
  }

  for item in &mut items {
    enrich_live_pair_meta(conn, apple_id, item)?;
  }

  Ok(IcloudSyncLoadAssetsResult {
    items,
    total: u32::try_from(total).map_err(|_| "download_failed 总数超出 u32".to_string())?,
  })
}

/// cloud_state Tab 角标：按列表展示条数（Live still+mov=1，态取更差一侧）
pub fn get_cloud_state_summary(
  conn: &Connection,
  apple_id: &str,
  sync_hidden: bool,
  sync_shared: bool,
) -> Result<IcloudSyncCloudStateSummary, String> {
  let scope_sql = super::db::catalog_sync_scopes_sql(sync_hidden, sync_shared);
  let sql = format!(
    "SELECT asset_id, part, cloud_state FROM assets WHERE apple_id = ?1 AND {scope_sql}"
  );
  let mut stmt = conn
    .prepare(&sql)
    .map_err(|e| format!("准备 cloud_state 汇总失败: {e}"))?;
  let rows = stmt
    .query_map(params![apple_id], |row| {
      Ok((
        row.get::<_, String>(0)?,
        row.get::<_, String>(1)?,
        row.get::<_, String>(2)?,
      ))
    })
    .map_err(|e| format!("查询 cloud_state 汇总失败: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("解析 cloud_state 汇总失败: {e}"))?;

  let last_catalog_at: Option<i64> = conn
    .query_row(
      "SELECT MAX(last_catalog_at) FROM assets WHERE apple_id = ?1",
      rusqlite::params![apple_id],
      |row| row.get(0),
    )
    .unwrap_or(None);

  let mut by_asset: std::collections::HashMap<String, Vec<(String, String)>> =
    std::collections::HashMap::new();
  for (asset_id, part, cloud_state) in rows {
    by_asset
      .entry(asset_id)
      .or_default()
      .push((part, cloud_state));
  }

  let shared_scope_total = super::db::count_logical_assets_by_catalog_scope(
    conn,
    apple_id,
    super::types::CatalogScope::Shared,
  )?;

  let mut summary = IcloudSyncCloudStateSummary {
    total: 0,
    cloud_only: 0,
    synced: 0,
    download_failed: 0,
    sync_skipped: 0,
    shared_scope_total,
    last_catalog_at,
  };
  summary.download_failed = count_download_failed(conn, apple_id)?;

  for parts in by_asset.values() {
    let still = parts.iter().find(|(p, _)| p == "still").map(|(_, s)| s.as_str());
    let mov = parts.iter().find(|(p, _)| p == "mov").map(|(_, s)| s.as_str());
    let display_states: Vec<String> = if let (Some(ss), Some(ms)) = (still, mov) {
      vec![worse_cloud_display(ss, ms)]
    } else {
      parts.iter().map(|(_, s)| s.clone()).collect()
    };
    for state in display_states {
      match CloudState::parse(&state) {
        Some(CloudState::CloudOnly) => summary.cloud_only = summary.cloud_only.saturating_add(1),
        Some(CloudState::Synced) => summary.synced = summary.synced.saturating_add(1),
        Some(CloudState::SyncSkipped) => {
          summary.sync_skipped = summary.sync_skipped.saturating_add(1)
        }
        None => {}
      }
    }
  }
  // 「全部」= cloud_only + synced + sync_skipped（与列表 Live 折合口径一致；不含派生 download_failed）
  summary.total = summary
    .cloud_only
    .saturating_add(summary.synced)
    .saturating_add(summary.sync_skipped);
  Ok(summary)
}

/// 抽屉云资产列表
#[tauri::command]
/// 抽屉云资产列表；`check_local_file=false` 跳过逐行 is_file（全量轻量元数据）
pub async fn icloud_sync_load_assets(
  app: AppHandle,
  offset: Option<u32>,
  limit: Option<u32>,
  cloud_state: Option<String>,
  date_from: Option<String>,
  date_to: Option<String>,
  filename_keyword: Option<String>,
  check_local_file: Option<bool>,
) -> Result<IcloudSyncLoadAssetsResult, String> {
  tokio::task::spawn_blocking(move || {
    let settings = load_settings(&app)?;
    let apple_id = settings.apple_id.trim();
    if apple_id.is_empty() {
      return Err("请先填写 Apple ID".to_string());
    }
    let filter = cloud_state
      .as_deref()
      .map(str::trim)
      .filter(|s| !s.is_empty() && *s != "all");
    let db_path = state_db_path(&app)?;
    let conn = open_db(&db_path)?;
    load_sync_assets(
      &conn,
      apple_id,
      offset.unwrap_or(0),
      limit.unwrap_or(50),
      filter,
      date_from.as_deref(),
      date_to.as_deref(),
      filename_keyword.as_deref(),
      settings.sync_hidden_album,
      settings.sync_shared_library,
      check_local_file.unwrap_or(true),
    )
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// FAB / 抽屉 cloud_state 计数
#[tauri::command]
pub async fn icloud_sync_get_cloud_state_summary(
  app: AppHandle,
) -> Result<IcloudSyncCloudStateSummary, String> {
  tokio::task::spawn_blocking(move || {
    let settings = load_settings(&app)?;
    let apple_id = settings.apple_id.trim();
    if apple_id.is_empty() {
      return Err("请先填写 Apple ID".to_string());
    }
    let db_path = state_db_path(&app)?;
    let conn = open_db(&db_path)?;
    get_cloud_state_summary(
      &conn,
      apple_id,
      settings.sync_hidden_album,
      settings.sync_shared_library,
    )
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::icloud_sync::db::{open_db, reconcile_synced_missing_local_files};
  use std::time::{SystemTime, UNIX_EPOCH};

  fn temp_db() -> (std::path::PathBuf, Connection) {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let path = std::env::temp_dir().join(format!("icloud-local-missing-{nanos}.db"));
    let conn = open_db(&path).expect("open");
    (path, conn)
  }

  fn insert_synced(conn: &Connection, asset_id: &str, sort_key: &str, dest: &str) {
    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, cloud_state, dest_path
        ) VALUES('u@x.com', ?1, ?2, ?3, 'photo', 'full', NULL, 'synced', ?4)
        "#,
        params![asset_id, sort_key, format!("{asset_id}.jpg"), dest],
      )
      .expect("insert");
  }

  #[test]
  fn load_assets_reports_local_file_present_for_synced_rows() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-local-present-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let present = dir.join("keep.jpg");
    std::fs::write(&present, b"x").unwrap();
    let gone = dir.join("gone.jpg");

    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, cloud_state, dest_path
        ) VALUES
          ('u@x.com', 'KEEP', '2024-01-01', 'keep.jpg', 'photo', 'full', NULL, 'synced', ?1),
          ('u@x.com', 'GONE', '2024-01-02', 'gone.jpg', 'photo', 'full', NULL, 'synced', ?2),
          ('u@x.com', 'EMPTY', '2024-01-03', 'empty.jpg', 'photo', 'full', NULL, 'synced', NULL)
        "#,
        params![present.to_str().unwrap(), gone.to_str().unwrap()],
      )
      .expect("insert synced");

    let result = load_sync_assets(&conn, "u@x.com", 0, 50, Some("synced"), None, None, None, true, true, true)
      .expect("load");
    let by_id: std::collections::HashMap<_, _> = result
      .items
      .into_iter()
      .map(|r| (r.asset_id.clone(), r.local_file_present))
      .collect();
    assert_eq!(by_id.get("KEEP"), Some(&true));
    assert_eq!(by_id.get("GONE"), Some(&false));
    assert_eq!(by_id.get("EMPTY"), Some(&false));
    let _ = std::fs::remove_file(&path);
    let _ = std::fs::remove_dir_all(&dir);
  }

  #[test]
  fn reconcile_synced_missing_local_files_downgrades_to_cloud_only() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-reconcile-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let present = dir.join("ok.jpg");
    std::fs::write(&present, b"x").unwrap();
    let gone = dir.join("gone.jpg");

    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, cloud_state, dest_path
        ) VALUES('u@x.com', 'OK', '2024-01-01', 'ok.jpg', 'photo', 'full', NULL, 'synced', ?1)
        "#,
        params![present.to_str().unwrap()],
      )
      .expect("insert ok");
    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, cloud_state, dest_path
        ) VALUES('u@x.com', 'GONE', '2024-01-02', 'gone.jpg', 'photo', 'full', NULL, 'synced', ?1)
        "#,
        params![gone.to_str().unwrap()],
      )
      .expect("insert gone");

    let changed = reconcile_synced_missing_local_files(&conn, "u@x.com").expect("reconcile");
    assert_eq!(changed, 1);

    let gone_state: String = conn
      .query_row(
        "SELECT cloud_state FROM assets WHERE asset_id='GONE'",
        [],
        |r| r.get(0),
      )
      .expect("gone state");
    assert_eq!(gone_state, CloudState::CloudOnly.as_str());

    let ok_state: String = conn
      .query_row(
        "SELECT cloud_state FROM assets WHERE asset_id='OK'",
        [],
        |r| r.get(0),
      )
      .expect("ok state");
    assert_eq!(ok_state, CloudState::Synced.as_str());

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn load_sync_assets_filters_by_sort_key_date_range() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-date-filter-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let dest = dir.join("x.jpg");
    std::fs::write(&dest, b"x").unwrap();
    let dest_s = dest.to_str().unwrap();

    insert_synced(&conn, "D1", "2024-01-15T10:00:00Z", dest_s);
    insert_synced(&conn, "D2", "2024-02-01T10:00:00Z", dest_s);
    insert_synced(&conn, "D3", "2024-03-10T10:00:00Z", dest_s);

    let jan = load_sync_assets(
      &conn,
      "u@x.com",
      0,
      50,
      Some("synced"),
      Some("2024-01-01"),
      Some("2024-01-31"),
      None,
      true,
      true,
      true,
    )
    .expect("jan");
    assert_eq!(jan.total, 1);
    assert_eq!(jan.items[0].asset_id, "D1");

    let feb_mar = load_sync_assets(
      &conn,
      "u@x.com",
      0,
      50,
      Some("synced"),
      Some("2024-02-01"),
      Some("2024-03-31"),
      None,
      true,
      true,
      true,
    )
    .expect("feb_mar");
    assert_eq!(feb_mar.total, 2);

    let by_name = load_sync_assets(
      &conn,
      "u@x.com",
      0,
      50,
      Some("synced"),
      None,
      None,
      Some("D2"),
      true,
      true,
      true,
    )
    .expect("by_name");
    // insert_synced 文件名为 `{asset_id}.jpg`
    assert_eq!(by_name.total, 1);
    assert_eq!(by_name.items[0].asset_id, "D2");

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(path);
  }

  fn insert_live_synced(conn: &Connection, asset_id: &str, sort_key: &str, still_dest: &str, mov_dest: &str) {
    for (part, dest, filename) in [
      ("still", still_dest, format!("{asset_id}.HEIC")),
      ("mov", mov_dest, format!("{asset_id}.MOV")),
    ] {
      conn
        .execute(
          r#"
          INSERT INTO assets(
            apple_id, asset_id, sort_key, original_filename, media_kind,
            part, download_status, cloud_state, dest_path
          ) VALUES('u@x.com', ?1, ?2, ?3, 'live', ?4, NULL, 'synced', ?5)
          "#,
          params![asset_id, sort_key, filename, part, dest],
        )
        .expect("insert live");
    }
  }

  #[test]
  fn load_sync_assets_live_ignores_indexed_dest_basename_for_display() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-live-dest-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let still_dest = dir.join("00002_IMG_0027.HEIC");
    let mov_dest = dir.join("00002_IMG_0027.mov");
    std::fs::write(&still_dest, b"s").unwrap();
    std::fs::write(&mov_dest, b"m").unwrap();

    for (part, dest) in [("still", still_dest.to_str().unwrap()), ("mov", mov_dest.to_str().unwrap())] {
      conn
        .execute(
          r#"
          INSERT INTO assets(
            apple_id, asset_id, sort_key, original_filename, media_kind,
            part, download_status, cloud_state, dest_path
          ) VALUES('u@x.com', 'L3', '2024-06-01', 'IMG_0027.HEIC', 'live', ?1, NULL, 'synced', ?2)
          "#,
          params![part, dest],
        )
        .expect("insert live with dest");
    }

    let page = load_sync_assets(&conn, "u@x.com", 0, 50, Some("synced"), None, None, None, true, true, true).expect("page");
    let live = page.items.iter().find(|r| r.asset_id == "L3").expect("live row");
    assert_eq!(live.live_mov_filename.as_deref(), Some("IMG_0027.MOV"));

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn load_sync_assets_live_same_catalog_filename_derives_mov_display() {
    let (path, conn) = temp_db();
    for part in ["still", "mov"] {
      conn
        .execute(
          r#"
          INSERT INTO assets(
            apple_id, asset_id, sort_key, original_filename, media_kind,
            part, download_status, cloud_state, dest_path
          ) VALUES('u@x.com', 'L2', '2024-06-01', 'IMG_1.HEIC', 'live', ?1, NULL, 'cloud_only', NULL)
          "#,
          params![part],
        )
        .expect("insert live same name");
    }
    let page = load_sync_assets(&conn, "u@x.com", 0, 50, None, None, None, None, true, true, true).expect("page");
    let live = page.items.iter().find(|r| r.asset_id == "L2").expect("live row");
    assert_eq!(live.live_mov_filename.as_deref(), Some("IMG_1.MOV"));
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn load_sync_assets_hides_live_mov_row() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-live-hide-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let still = dir.join("live.jpg");
    let mov = dir.join("live.mov");
    std::fs::write(&still, b"s").unwrap();
    std::fs::write(&mov, b"m").unwrap();

    insert_live_synced(
      &conn,
      "L1",
      "2024-06-01T12:00:00Z",
      still.to_str().unwrap(),
      mov.to_str().unwrap(),
    );
    insert_synced(&conn, "P1", "2024-06-02", still.to_str().unwrap());

    let page = load_sync_assets(&conn, "u@x.com", 0, 50, Some("synced"), None, None, None, true, true, true).expect("page");
    assert_eq!(page.total, 2, "live pair counts as one row");
    assert_eq!(page.items.len(), 2);
    assert!(page.items.iter().all(|r| r.part != "mov"));
    let live = page
      .items
      .iter()
      .find(|r| r.asset_id == "L1" && r.part == "still")
      .expect("live still row");
    assert_eq!(live.original_filename, "L1.HEIC");
    assert_eq!(live.live_mov_filename.as_deref(), Some("L1.MOV"));

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn download_failed_summary_and_filter_only_active_job() {
    let (path, conn) = temp_db();
    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, active_job_id, cloud_state
        ) VALUES('u@x.com', 'F1', '2024-01-01', 'a.jpg', 'photo', 'full', 'failed', 1, 'cloud_only')
        "#,
        [],
      )
      .expect("insert failed active");
    conn
      .execute(
        r#"
        INSERT INTO assets(
          apple_id, asset_id, sort_key, original_filename, media_kind,
          part, download_status, cloud_state
        ) VALUES('u@x.com', 'F2', '2024-01-02', 'b.jpg', 'photo', 'full', 'failed', 'cloud_only')
        "#,
        [],
      )
      .expect("insert failed orphan");

    let summary = get_cloud_state_summary(&conn, "u@x.com", true, true).expect("summary");
    assert_eq!(summary.download_failed, 1);

    let page =
      load_sync_assets(&conn, "u@x.com", 0, 50, Some("download_failed"), None, None, None, true, true, true).expect("page");
    assert_eq!(page.total, 1);
    assert_eq!(page.items[0].asset_id, "F1");
    assert_eq!(page.items[0].download_status.as_deref(), Some("failed"));

    let _ = std::fs::remove_file(path);
  }

  #[test]
  fn cloud_state_summary_counts_live_as_one() {
    let (path, conn) = temp_db();
    let dir = std::env::temp_dir().join(format!(
      "icloud-summary-live-{}",
      SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    let still = dir.join("live.jpg");
    let mov = dir.join("live.mov");
    std::fs::write(&still, b"s").unwrap();
    std::fs::write(&mov, b"m").unwrap();

    insert_live_synced(
      &conn,
      "L1",
      "2024-06-01T12:00:00Z",
      still.to_str().unwrap(),
      mov.to_str().unwrap(),
    );
    // still synced、mov cloud_only → 展示取更差一侧 cloud_only，计 1
    conn
      .execute(
        "UPDATE assets SET cloud_state = 'cloud_only' WHERE asset_id = 'L1' AND part = 'mov'",
        [],
      )
      .expect("downgrade mov");
    insert_synced(&conn, "P1", "2024-06-02", still.to_str().unwrap());

    let summary = get_cloud_state_summary(&conn, "u@x.com", true, true).expect("summary");
    assert_eq!(summary.synced, 1, "photo only");
    assert_eq!(summary.cloud_only, 1, "live pair as one with worse state");
    assert_eq!(summary.total, 2, "全部 = synced + cloud_only");

    let _ = std::fs::remove_dir_all(&dir);
    let _ = std::fs::remove_file(path);
  }
}
