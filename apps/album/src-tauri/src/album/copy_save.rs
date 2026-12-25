//! 相册编辑结果另存副本
//! 职责：将 JPEG 字节写入原图同目录、入库并生成缩略图
//! 适用：灯箱擦除 / 高清修复「保存」；不覆盖原图；文件名统一 `{stem}_copy_{ts}.jpg`

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use tauri::{AppHandle, State};

use super::cache_dirs;
use super::db;
use super::ffmpeg;
use super::settings::{album_dir, load_settings};
use super::thumbnail;
use super::types::{MediaFile, MediaKind, ALBUM_THUMB_GENERATE_SIZE};
use super::AlbumState;

/// 另存为同目录 JPEG 副本并入库（擦除 / 修复共用）
/// @param source_path 原图绝对路径（须在相册根下）
/// @param jpeg_bytes JPEG 字节
#[tauri::command]
pub async fn album_save_copy(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
  source_path: String,
  jpeg_bytes: Vec<u8>,
) -> Result<MediaFile, String> {
  if jpeg_bytes.is_empty() {
    return Err("另存内容为空".to_string());
  }
  let source_path = source_path.trim().to_string();
  if source_path.is_empty() {
    return Err("缺少原图路径".to_string());
  }

  let file = tokio::task::spawn_blocking(move || -> Result<MediaFile, String> {
    let settings = load_settings(&app)?;
    let root = settings.root_dir.trim();
    if root.is_empty() {
      return Err("未配置相册根目录".to_string());
    }
    let root_path = PathBuf::from(root);
    let src = PathBuf::from(&source_path);
    if !src.starts_with(&root_path) {
      return Err("原图不在相册根目录内".to_string());
    }
    if !src.is_file() {
      return Err("原图不存在".to_string());
    }

    let dest = unique_copy_path(&src)?;
    if let Some(parent) = dest.parent() {
      std::fs::create_dir_all(parent).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    std::fs::write(&dest, &jpeg_bytes).map_err(|e| format!("写入副本失败: {e}"))?;

    let album_data_dir = album_dir(&app)?;
    let conn = db::open_db(&album_data_dir)?;
    let dest_str = dest.to_string_lossy().to_string();
    let media = build_media_file(root, &dest)?;
    db::upsert_media_file(&conn, root, &media)?;

    let app_data = cache_dirs::app_data_from_album_dir(&album_data_dir);
    let thumbs_dir = cache_dirs::thumbs_dir(app_data);
    let preview_dir = cache_dirs::preview_cache_dir(app_data);
    let ffmpeg_bin = ffmpeg::resolve_ffmpeg_binary(&app);
    let outcome = thumbnail::generate_thumbnail(
      &dest_str,
      &thumbs_dir,
      &preview_dir,
      ALBUM_THUMB_GENERATE_SIZE,
      ffmpeg_bin.as_deref(),
    );
    let mut saved = media;
    if outcome.thumb_path.is_some() || outcome.preview_path.is_some() {
      let _ = db::update_cache_paths_batch(
        &conn,
        &[(
          dest_str.clone(),
          outcome.thumb_path.clone(),
          outcome.preview_path.clone(),
          outcome.width,
          outcome.height,
        )],
      );
      saved.thumb_path = outcome.thumb_path;
      saved.preview_path = outcome.preview_path;
      saved.width = outcome.width.or(saved.width);
      saved.height = outcome.height.or(saved.height);
    }
    Ok(saved)
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))??;

  if let Ok(guard) = state.lock() {
    guard.dirty.store(true, Ordering::SeqCst);
  }
  Ok(file)
}

/// 同目录唯一副本名：`{stem}_copy_{unixSecs}.jpg`
fn unique_copy_path(src: &Path) -> Result<PathBuf, String> {
  let parent = src.parent().ok_or_else(|| "无法解析原图目录".to_string())?;
  let stem = src
    .file_stem()
    .and_then(|s| s.to_str())
    .unwrap_or("copy");
  let ts = std::time::SystemTime::now()
    .duration_since(std::time::UNIX_EPOCH)
    .map(|d| d.as_secs())
    .unwrap_or(0);
  let mut candidate = parent.join(format!("{stem}_copy_{ts}.jpg"));
  let mut n = 1u32;
  while candidate.exists() {
    candidate = parent.join(format!("{stem}_copy_{ts}_{n}.jpg"));
    n += 1;
    if n > 99 {
      return Err("无法生成唯一文件名".to_string());
    }
  }
  Ok(candidate)
}

fn build_media_file(root: &str, file_path: &Path) -> Result<MediaFile, String> {
  let meta = std::fs::metadata(file_path).map_err(|e| format!("读文件元数据失败: {e}"))?;
  let size = meta.len();
  let modified = meta
    .modified()
    .ok()
    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0);
  let name = file_path
    .file_name()
    .and_then(|n| n.to_str())
    .unwrap_or_default()
    .to_string();
  let parent = file_path.parent().unwrap_or(file_path);
  let rel_dir = parent
    .strip_prefix(Path::new(root))
    .ok()
    .map(|p| {
      let s = p.to_string_lossy().replace('\\', "/");
      if s.is_empty() {
        ".".to_string()
      } else {
        s
      }
    })
    .unwrap_or_else(|| ".".to_string());

  Ok(MediaFile {
    path: file_path.to_string_lossy().to_string(),
    name,
    kind: MediaKind::Image,
    size,
    modified,
    ext: "jpg".into(),
    thumb_path: None,
    preview_path: None,
    playback_path: None,
    video_path: None,
    capture_at: None,
    capture_at_source: None,
    capture_at_probed: false,
    rel_dir,
    camera: None,
    width: None,
    height: None,
    duration_ms: None,
    origin: Some("local".into()),
    origin_asset_id: None,
    origin_account: None,
    origin_album: None,
    origin_filename: None,
    added_at: None,
    latitude: None,
    longitude: None,
  })
}
