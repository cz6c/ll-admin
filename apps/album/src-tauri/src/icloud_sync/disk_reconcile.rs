//! 刷新目录后的磁盘对账
//! 职责：目录落库后，把磁盘上仍在的已下载文件认回同步表，并按列补回相册表的云端身份字段
//! 适用：卸载时清掉应用数据、下载文件仍在、重装后重新拉目录的场景
//! @note 只更新已有记录，不下载、不改名、不删文件；不走下载入库（那会按扩展名重写 kind、清空 video_path，拆开实况）

use std::collections::HashMap;
use std::path::{Path, PathBuf};

use rusqlite::{params, Connection};

use super::naming::{account_dir_name, asset_id_token16, sync_asset_filename};
use super::types::{AssetPart, CatalogScope};

struct CatalogAsset {
  id: i64,
  asset_id: String,
  capture_at: Option<String>,
  added_at: Option<String>,
  latitude: Option<f64>,
  longitude: Option<f64>,
  original_filename: String,
  part: AssetPart,
  dest_path: Option<String>,
  cloud_state: String,
  download_status: Option<String>,
  catalog_scope: CatalogScope,
}

struct DiskFile {
  name: String,
  path: PathBuf,
}

/// 路径比对键：统一分隔符；Windows 大小写不敏感
fn path_key(path: &str) -> String {
  let unified = path.replace('\\', "/");
  if cfg!(windows) {
    unified.to_lowercase()
  } else {
    unified
  }
}

fn non_empty_file(path: &Path) -> bool {
  std::fs::metadata(path)
    .map(|m| m.is_file() && m.len() > 0)
    .unwrap_or(false)
}

fn scope_dir(output_dir: &str, apple_id: &str, scope: CatalogScope) -> PathBuf {
  let dir = Path::new(output_dir).join(account_dir_name(apple_id));
  match scope {
    CatalogScope::Hidden => dir.join("Hidden"),
    CatalogScope::Shared => dir.join("Shared"),
    CatalogScope::Library => dir,
  }
}

/// 同步落盘名 yyyyMMdd_HHmmss_id16.ext → (id16 小写, 扩展名小写)
fn sync_name_parts(name: &str) -> Option<(String, String)> {
  let path = Path::new(name);
  let stem = path.file_stem()?.to_str()?;
  let ext = path.extension()?.to_str()?;
  let segs: Vec<&str> = stem.split('_').collect();
  let [ymd, hms, id16] = segs.as_slice() else {
    return None;
  };
  let digits = |s: &str, n: usize| s.len() == n && s.bytes().all(|b| b.is_ascii_digit());
  if !digits(ymd, 8) || !digits(hms, 6) || id16.len() != 16 || !id16.bytes().all(|b| b.is_ascii_hexdigit()) {
    return None;
  }
  Some((id16.to_ascii_lowercase(), ext.to_ascii_lowercase()))
}

fn list_files(dir: &Path) -> Vec<DiskFile> {
  let Ok(entries) = std::fs::read_dir(dir) else {
    return Vec::new();
  };
  entries
    .filter_map(|e| e.ok())
    .map(|e| e.path())
    .filter(|p| non_empty_file(p))
    .filter_map(|p| {
      let name = p.file_name()?.to_str()?.to_string();
      Some(DiskFile { name, path: p })
    })
    .collect()
}

/// 正向匹配：先比期望落盘名；对不上时（用户改过拍摄时间前缀）在同目录按 id16 + 扩展名找唯一候选
fn find_on_disk(files: &[DiskFile], expected_name: &str, asset_id: &str) -> Option<PathBuf> {
  if let Some(hit) = files.iter().find(|f| f.name.eq_ignore_ascii_case(expected_name)) {
    return Some(hit.path.clone());
  }
  let (_, ext) = sync_name_parts(expected_name)?;
  let id16 = asset_id_token16(asset_id);
  let mut candidates = files.iter().filter(|f| {
    sync_name_parts(&f.name).is_some_and(|(id, e)| id == id16 && e == ext)
  });
  let first = candidates.next()?;
  if candidates.next().is_some() {
    return None;
  }
  Some(first.path.clone())
}

fn load_account_assets(conn: &Connection, apple_id: &str) -> Result<Vec<CatalogAsset>, String> {
  let mut stmt = conn
    .prepare(
      r#"
      SELECT id, asset_id, capture_at, added_at, latitude, longitude, original_filename,
             part, dest_path, cloud_state, download_status, catalog_scope
      FROM assets WHERE apple_id = ?1
      "#,
    )
    .map_err(|e| format!("准备磁盘对账查询失败: {e}"))?;
  let rows = stmt
    .query_map(params![apple_id], |r| {
      let part_s: String = r.get(7)?;
      let scope_s: Option<String> = r.get(11)?;
      Ok(CatalogAsset {
        id: r.get(0)?,
        asset_id: r.get(1)?,
        capture_at: r.get(2)?,
        added_at: r.get(3)?,
        latitude: r.get(4)?,
        longitude: r.get(5)?,
        original_filename: r.get(6)?,
        part: AssetPart::parse(&part_s).unwrap_or(AssetPart::Full),
        dest_path: r.get(8)?,
        cloud_state: r.get(9)?,
        download_status: r.get(10)?,
        catalog_scope: CatalogScope::parse(scope_s.unwrap_or_default().as_str()),
      })
    })
    .map_err(|e| format!("查询磁盘对账资产失败: {e}"))?
    .collect::<Result<Vec<_>, _>>()
    .map_err(|e| format!("解析磁盘对账资产失败: {e}"))?;
  Ok(rows)
}

/// 相册表路径索引：path → 行 path；video_path → 实况静帧行 path
struct MediaIndex {
  by_path: HashMap<String, String>,
  by_video_path: HashMap<String, String>,
}

fn load_media_index(media: &Connection) -> Result<MediaIndex, String> {
  let mut stmt = media
    .prepare("SELECT path, video_path FROM media")
    .map_err(|e| format!("准备相册路径索引失败: {e}"))?;
  let rows = stmt
    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))
    .map_err(|e| format!("查询相册路径索引失败: {e}"))?;
  let mut index = MediaIndex {
    by_path: HashMap::new(),
    by_video_path: HashMap::new(),
  };
  for row in rows {
    let (path, video_path) = row.map_err(|e| format!("解析相册路径索引失败: {e}"))?;
    if let Some(vp) = video_path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
      index.by_video_path.insert(path_key(vp), path.clone());
    }
    index.by_path.insert(path_key(&path), path);
  }
  Ok(index)
}

fn nonempty(s: Option<&str>) -> Option<&str> {
  s.map(str::trim).filter(|s| !s.is_empty())
}

/// 只按列补身份字段；不碰 kind、video_path、capture_at、capture_at_source
fn fill_media_identity(
  media: &Connection,
  row_path: &str,
  asset: &CatalogAsset,
  apple_id: &str,
) -> Result<(), String> {
  let album = match asset.catalog_scope {
    CatalogScope::Hidden => Some("Hidden"),
    CatalogScope::Shared => Some("Shared"),
    CatalogScope::Library => None,
  };
  media
    .execute(
      r#"
      UPDATE media SET
        origin = 'icloud',
        origin_asset_id = ?2,
        origin_account = ?3,
        origin_album = COALESCE(?4, origin_album),
        origin_filename = COALESCE(?5, origin_filename),
        added_at = COALESCE(?6, added_at),
        latitude = COALESCE(?7, latitude),
        longitude = COALESCE(?8, longitude)
      WHERE path = ?1
      "#,
      params![
        row_path,
        asset.asset_id,
        apple_id,
        album,
        nonempty(Some(&asset.original_filename)),
        nonempty(asset.added_at.as_deref()),
        asset.latitude,
        asset.longitude,
      ],
    )
    .map_err(|e| format!("补回相册身份字段失败: {e}"))?;
  Ok(())
}

/**
 * 刷新目录落库后：磁盘上仍在的已下载文件对账回同步表与相册表
 *
 * - 同步表：匹配到非空文件 → dest_path、cloud_state=synced、download_status=NULL；
 *   已 synced 且 dest_path 指向的文件仍在时沿用该路径，不改 last_synced_at
 * - 相册表：匹配文件对应的已有行补 origin / origin_asset_id / origin_account / origin_album /
 *   origin_filename / added_at / 目录里有值的经纬度；实况 mov 补到 video_path 指向它的静帧行
 * - 云端已删除的资产不在目录里，无法正向算出文件名，不对账
 * - cloud_state=sync_skipped 的项保持跳过，不改同步表
 *
 * @returns 匹配到磁盘文件的同步表行数
 */
pub(crate) fn reconcile_downloaded_files_after_catalog(
  state: &Connection,
  media: Option<&Connection>,
  apple_id: &str,
  output_dir: &str,
) -> Result<u32, String> {
  let assets = load_account_assets(state, apple_id)?;
  if assets.is_empty() {
    return Ok(0);
  }
  let media_index = match media {
    Some(conn) => Some(load_media_index(conn)?),
    None => None,
  };
  let mut dir_cache: HashMap<PathBuf, Vec<DiskFile>> = HashMap::new();
  let now = chrono::Utc::now().timestamp();
  let mut matched = 0u32;

  for asset in &assets {
    let bound = asset
      .dest_path
      .as_deref()
      .map(str::trim)
      .filter(|p| !p.is_empty() && non_empty_file(Path::new(p)))
      .map(PathBuf::from);
    let found = match bound {
      Some(p) if asset.cloud_state == "synced" => Some(p),
      _ => {
        let dir = scope_dir(output_dir, apple_id, asset.catalog_scope);
        let files = dir_cache
          .entry(dir.clone())
          .or_insert_with(|| list_files(&dir));
        let expected = sync_asset_filename(
          asset.capture_at.as_deref(),
          &asset.asset_id,
          &asset.original_filename,
          asset.part,
        );
        find_on_disk(files, &expected, &asset.asset_id)
      }
    };
    let Some(file) = found else {
      continue;
    };
    matched += 1;
    let file_str = file.to_string_lossy().into_owned();

    let same_dest = asset
      .dest_path
      .as_deref()
      .is_some_and(|p| path_key(p.trim()) == path_key(&file_str));
    let keep = asset.cloud_state == "synced" && same_dest;
    // 共享图库按策略跳过的项保持 sync_skipped，不因本地文件还在而改成已同步
    let skipped = asset.cloud_state == "sync_skipped";
    if !skipped && !(keep && asset.download_status.is_none()) {
      let dest_to_write = if same_dest {
        asset.dest_path.clone().unwrap_or_else(|| file_str.clone())
      } else {
        file_str.clone()
      };
      state
        .execute(
          r#"
          UPDATE assets SET
            dest_path = ?1,
            cloud_state = 'synced',
            download_status = NULL,
            last_synced_at = CASE WHEN ?2 = 1 THEN last_synced_at ELSE ?3 END
          WHERE id = ?4
          "#,
          params![dest_to_write, if keep { 1 } else { 0 }, now, asset.id],
        )
        .map_err(|e| format!("对账写回同步表失败: {e}"))?;
    }

    if let (Some(conn), Some(index)) = (media, media_index.as_ref()) {
      let key = path_key(&file_str);
      let mut targets: Vec<&String> = Vec::new();
      if asset.part == AssetPart::Mov {
        if let Some(still) = index.by_video_path.get(&key) {
          targets.push(still);
        }
      }
      if let Some(own) = index.by_path.get(&key) {
        if !targets.contains(&own) {
          targets.push(own);
        }
      }
      for row_path in targets {
        fill_media_identity(conn, row_path, asset, apple_id)?;
      }
    }
  }
  Ok(matched)
}

#[cfg(test)]
mod tests {
  use super::*;
  use crate::icloud_sync::db::open_db as open_state_db;

  struct Fixture {
    base: PathBuf,
    output_dir: PathBuf,
    state: Connection,
    media: Connection,
  }

  const APPLE: &str = "user@icloud.com";

  fn fixture(tag: &str) -> Fixture {
    let nanos = std::time::SystemTime::now()
      .duration_since(std::time::UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let base = std::env::temp_dir().join(format!("icloud_disk_reconcile_{tag}_{nanos}"));
    let output_dir = base.join("root").join("iCloudSync");
    std::fs::create_dir_all(output_dir.join(APPLE)).expect("mkdir");
    let state = open_state_db(&base.join("state.db")).expect("state");
    let media = crate::album::db::open_db(&base).expect("media");
    Fixture {
      base,
      output_dir,
      state,
      media,
    }
  }

  fn insert_asset(f: &Fixture, asset_id: &str, part: &str, filename: &str, capture_at: &str, added_at: &str) {
    f.state
      .execute(
        r#"
        INSERT INTO assets(apple_id, asset_id, sort_key, original_filename, media_kind, part,
          cloud_state, capture_at, added_at, latitude, longitude, catalog_scope)
        VALUES (?1, ?2, 'k', ?3, 'photo', ?4, 'cloud_only', ?5, ?6, 22.5, 114.1, 'library')
        "#,
        params![APPLE, asset_id, filename, part, capture_at, added_at],
      )
      .expect("insert asset");
  }

  fn write_download(f: &Fixture, name: &str) -> String {
    let p = f.output_dir.join(APPLE).join(name);
    std::fs::write(&p, b"data").expect("write");
    p.to_string_lossy().into_owned()
  }

  fn insert_media(f: &Fixture, path: &str, kind: &str, video_path: Option<&str>, capture_at: &str) {
    let name = Path::new(path).file_name().unwrap().to_string_lossy().into_owned();
    f.media
      .execute(
        r#"
        INSERT INTO media(path, root, rel_dir, name, kind, size, modified, ext, scanned_at, fail_count,
          video_path, capture_at, capture_at_source, origin, origin_account)
        VALUES (?1, 'root', 'iCloudSync', ?2, ?3, 4, 1, 'x', 0, 0, ?4, ?5, 'filename', 'icloud', ?6)
        "#,
        params![path, name, kind, video_path, capture_at, APPLE],
      )
      .expect("insert media");
  }

  fn expected(capture_at: &str, asset_id: &str, filename: &str, part: AssetPart) -> String {
    sync_asset_filename(Some(capture_at), asset_id, filename, part)
  }

  type AssetState = (Option<String>, String, Option<String>, Option<i64>);

  fn asset_state(f: &Fixture, asset_id: &str, part: &str) -> AssetState {
    f.state
      .query_row(
        "SELECT dest_path, cloud_state, download_status, last_synced_at FROM assets WHERE asset_id = ?1 AND part = ?2",
        params![asset_id, part],
        |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
      )
      .expect("asset state")
  }

  type Identity = (
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<f64>,
    String,
    Option<String>,
    Option<String>,
    String,
  );

  fn media_identity(f: &Fixture, path: &str) -> Identity {
    f.media
      .query_row(
        "SELECT origin_asset_id, origin_filename, added_at, origin_account, latitude, kind, video_path, capture_at, capture_at_source FROM media WHERE path = ?1",
        params![path],
        |r| {
          Ok((
            r.get(0)?,
            r.get(1)?,
            r.get(2)?,
            r.get(3)?,
            r.get(4)?,
            r.get(5)?,
            r.get(6)?,
            r.get(7)?,
            r.get(8)?,
          ))
        },
      )
      .expect("media row")
  }

  fn run(f: &Fixture) -> u32 {
    reconcile_downloaded_files_after_catalog(&f.state, Some(&f.media), APPLE, &f.output_dir.to_string_lossy())
      .expect("reconcile")
  }

  #[test]
  fn exact_name_restores_sync_and_media_identity() {
    let f = fixture("exact");
    insert_asset(&f, "A1", "full", "IMG_1.JPG", "2024-01-15T12:30:45Z", "2024-02-01T00:00:00Z");
    let path = write_download(&f, &expected("2024-01-15T12:30:45Z", "A1", "IMG_1.JPG", AssetPart::Full));
    insert_media(&f, &path, "image", None, "2024-01-15T20:30:45");

    assert_eq!(run(&f), 1);
    let state = asset_state(&f, "A1", "full");
    assert_eq!(state.0.as_deref(), Some(path.as_str()));
    assert_eq!(state.1, "synced");
    assert_eq!(state.2, None);
    let id = media_identity(&f, &path);
    assert_eq!(id.0.as_deref(), Some("A1"));
    assert_eq!(id.1.as_deref(), Some("IMG_1.JPG"));
    assert_eq!(id.2.as_deref(), Some("2024-02-01T00:00:00Z"));
    assert_eq!(id.4, Some(22.5));
    assert_eq!(id.7.as_deref(), Some("2024-01-15T20:30:45"));
    assert_eq!(id.8, "filename");

    // 重复执行：结果不变，last_synced_at 不被刷新
    assert_eq!(run(&f), 1);
    assert_eq!(asset_state(&f, "A1", "full"), state);
    assert_eq!(media_identity(&f, &path), id);
    let _ = std::fs::remove_dir_all(&f.base);
  }

  #[test]
  fn renamed_capture_prefix_matches_by_id16_and_keeps_user_capture() {
    let f = fixture("renamed");
    insert_asset(&f, "A2", "full", "IMG_2.HEIC", "2024-01-15T12:30:45Z", "2024-02-01T00:00:00Z");
    let id16 = asset_id_token16("A2");
    let path = write_download(&f, &format!("20200101_010203_{id16}.HEIC"));
    insert_media(&f, &path, "image", None, "2020-01-01T01:02:03");
    f.media
      .execute("UPDATE media SET capture_at_source = 'user' WHERE path = ?1", params![path])
      .expect("mark user");

    assert_eq!(run(&f), 1);
    let (dest, cloud, dl, _) = asset_state(&f, "A2", "full");
    assert_eq!(dest.as_deref(), Some(path.as_str()));
    assert_eq!(cloud, "synced");
    assert_eq!(dl, None);
    let id = media_identity(&f, &path);
    assert_eq!(id.0.as_deref(), Some("A2"));
    assert_eq!(id.7.as_deref(), Some("2020-01-01T01:02:03"));
    assert_eq!(id.8, "user");
    let _ = std::fs::remove_dir_all(&f.base);
  }

  #[test]
  fn ambiguous_id16_candidates_are_skipped() {
    let f = fixture("ambig");
    insert_asset(&f, "A3", "full", "IMG_3.JPG", "2024-01-15T12:30:45Z", "2024-02-01T00:00:00Z");
    let id16 = asset_id_token16("A3");
    write_download(&f, &format!("20200101_010203_{id16}.JPG"));
    write_download(&f, &format!("20210101_010203_{id16}.JPG"));
    assert_eq!(run(&f), 0);
    let (dest, cloud, _, _) = asset_state(&f, "A3", "full");
    assert_eq!(dest, None);
    assert_eq!(cloud, "cloud_only");
    let _ = std::fs::remove_dir_all(&f.base);
  }

  #[test]
  fn live_photo_pair_is_not_split() {
    let f = fixture("live");
    insert_asset(&f, "L1", "still", "IMG_9.HEIC", "2024-03-01T01:02:03Z", "2024-03-02T00:00:00Z");
    insert_asset(&f, "L1", "mov", "IMG_9.HEIC", "2024-03-01T01:02:03Z", "2024-03-02T00:00:00Z");
    let still = write_download(&f, &expected("2024-03-01T01:02:03Z", "L1", "IMG_9.HEIC", AssetPart::Still));
    let mov = write_download(&f, &expected("2024-03-01T01:02:03Z", "L1", "IMG_9.HEIC", AssetPart::Mov));
    insert_media(&f, &still, "livephoto", Some(&mov), "2024-03-01T09:02:03");

    assert_eq!(run(&f), 2);
    assert_eq!(asset_state(&f, "L1", "still").0.as_deref(), Some(still.as_str()));
    assert_eq!(asset_state(&f, "L1", "mov").0.as_deref(), Some(mov.as_str()));
    assert_eq!(asset_state(&f, "L1", "mov").1, "synced");
    let id = media_identity(&f, &still);
    assert_eq!(id.0.as_deref(), Some("L1"));
    assert_eq!(id.1.as_deref(), Some("IMG_9.HEIC"));
    assert_eq!(id.2.as_deref(), Some("2024-03-02T00:00:00Z"));
    assert_eq!(id.5, "livephoto");
    assert_eq!(id.6.as_deref(), Some(mov.as_str()));
    let rows: i64 = f.media.query_row("SELECT COUNT(*) FROM media", [], |r| r.get(0)).expect("count");
    assert_eq!(rows, 1);
    let _ = std::fs::remove_dir_all(&f.base);
  }

  #[test]
  fn sync_skipped_with_local_file_stays_skipped() {
    let f = fixture("skipped");
    insert_asset(&f, "A5", "full", "IMG_5.JPG", "2024-01-15T12:30:45Z", "2024-02-01T00:00:00Z");
    f.state
      .execute(
        "UPDATE assets SET cloud_state = 'sync_skipped', catalog_scope = 'shared' WHERE asset_id = 'A5'",
        [],
      )
      .expect("mark skipped");
    let name = expected("2024-01-15T12:30:45Z", "A5", "IMG_5.JPG", AssetPart::Full);
    let dir = f.output_dir.join(APPLE).join("Shared");
    std::fs::create_dir_all(&dir).expect("shared dir");
    std::fs::write(dir.join(&name), b"data").expect("write");

    run(&f);
    let (dest, cloud, _, _) = asset_state(&f, "A5", "full");
    assert_eq!(cloud, "sync_skipped");
    assert_eq!(dest, None);
    run(&f);
    assert_eq!(asset_state(&f, "A5", "full").1, "sync_skipped");
    let _ = std::fs::remove_dir_all(&f.base);
  }

  #[test]
  fn missing_file_and_empty_file_stay_cloud_only() {
    let f = fixture("missing");
    insert_asset(&f, "A4", "full", "IMG_4.PNG", "2024-01-15T12:30:45Z", "2024-02-01T00:00:00Z");
    let name = expected("2024-01-15T12:30:45Z", "A4", "IMG_4.PNG", AssetPart::Full);
    std::fs::write(f.output_dir.join(APPLE).join(&name), b"").expect("empty");
    assert_eq!(run(&f), 0);
    assert_eq!(asset_state(&f, "A4", "full").1, "cloud_only");
    let _ = std::fs::remove_dir_all(&f.base);
  }
}
