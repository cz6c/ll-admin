//! 目录扫描器
//! 职责：递归扫描、实况配对、增量索引、后台缩略图与事件推送

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use rusqlite::params;
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

use super::cache_dirs;
use super::db;
use super::ffmpeg;
use super::media_meta::{resolve_capture_meta, MediaMetaFill};
use super::scan_state::ScanCancelToken;
use super::thumbnail;
use super::types::{
  AlbumScanProgressPayload, AlbumThumbReadyPayload, MediaFile,
  MediaGroup, MediaKind,
};

pub const ALBUM_SCAN_PROGRESS_EVENT: &str = "album://scan-progress";
pub const ALBUM_THUMB_READY_EVENT: &str = "album://thumb-ready";

fn emit_scan_progress(app: &AppHandle, phase: &str, done: u32, total: u32) {
  emit_scan_progress_ex(app, phase, done, total, None);
}

fn emit_scan_progress_ex(
  app: &AppHandle,
  phase: &str,
  done: u32,
  total: u32,
  failed: Option<u32>,
) {
  let _ = app.emit(
    ALBUM_SCAN_PROGRESS_EVENT,
    AlbumScanProgressPayload {
      phase: phase.to_string(),
      done,
      total,
      failed,
    },
  );
}

fn emit_thumb_ready(
  app: &AppHandle,
  path: &str,
  thumb_path: Option<String>,
  preview_path: Option<String>,
  capture_at: Option<String>,
  capture_at_source: Option<String>,
  capture_at_probed: Option<bool>,
  camera: Option<String>,
  width: Option<u32>,
  height: Option<u32>,
  playback_path: Option<String>,
) {
  let _ = app.emit(
    ALBUM_THUMB_READY_EVENT,
    AlbumThumbReadyPayload {
      path: path.to_string(),
      thumb_path,
      preview_path,
      capture_at,
      capture_at_source,
      capture_at_probed,
      camera,
      width,
      height,
      playback_path,
      duration_ms: None,
    },
  );
}

/// 视频时长回填专用推送：只带时长与 ffmpeg 探测分辨率，其余字段留空让前端保持原值
fn emit_video_probe_ready(
  app: &AppHandle,
  path: &str,
  duration_ms: u64,
  width: Option<u32>,
  height: Option<u32>,
) {
  let _ = app.emit(
    ALBUM_THUMB_READY_EVENT,
    AlbumThumbReadyPayload {
      path: path.to_string(),
      thumb_path: None,
      preview_path: None,
      capture_at: None,
      capture_at_source: None,
      capture_at_probed: None,
      camera: None,
      width,
      height,
      playback_path: None,
      duration_ms: Some(duration_ms),
    },
  );
}

/// EXIF/sync 回填并行度（每线程自开只读 sync 库）
const META_PARALLEL: usize = 4;
/// 视频时长 ffmpeg 探测并行度：单次只读容器头，进程启动为主要开销，4 路足够且不抢缩略图 CPU
const VIDEO_PROBE_PARALLEL: usize = 4;

// ---- 展示管线写库批量（大批量加载中断后只续跑剩余项；按单条成本取舍） ----
/// ② 缩略图/HEIC 预览：解码+写盘较重
const THUMB_CACHE_DB_FLUSH: usize = 8;
/// ③ 元数据 EXIF：每批内 4 线程解析，16 条一提交
const META_DB_FLUSH: usize = 16;
/// ③ 图片尺寸：仅读文件头，可略大
const DIMENSIONS_DB_FLUSH: usize = 32;
/// ③ 视频探测：子进程开销，每 worker 批次落库
const VIDEO_PROBE_DB_FLUSH: usize = 12;
/// ④ 播放代理转码：极慢，段内并行、段间落库
const PLAYBACK_PREWARM_SEGMENT: usize = 8;

/// 缩略图已就绪后：EXIF/sync 仅补空字段，并总是落探测标记
fn persist_meta_for_paths(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  paths: &[String],
) {
  if paths.is_empty() {
    return;
  }
  let parallelism = META_PARALLEL.min(paths.len()).max(1);
  let chunk_size = paths.len().div_ceil(parallelism);
  let mut fills: Vec<(String, MediaMetaFill)> = Vec::with_capacity(paths.len());

  std::thread::scope(|s| {
    let handles: Vec<_> = paths
      .chunks(chunk_size)
      .map(|chunk| {
        s.spawn(move || {
          chunk
            .iter()
            .map(|path| (path.clone(), resolve_capture_meta(path, None)))
            .collect::<Vec<_>>()
        })
      })
      .collect();
    for handle in handles {
      if let Ok(part) = handle.join() {
        fills.extend(part);
      }
    }
  });

  if fills.is_empty() {
    return;
  }
  let _ = db::update_meta_fill_batch(conn, &fills);
  for (path, fill) in fills {
    emit_thumb_ready(
      app,
      &path,
      None,
      None,
      fill.capture_at,
      fill.capture_at_source,
      Some(true),
      fill.camera,
      None,
      None,
      None,
    );
  }
}

/// 缩略图后是否还有 meta / 尺寸 / 视频时长 / Live 代理待办（已就绪则整段跳过）
fn has_post_thumb_work(conn: &rusqlite::Connection, root: &str) -> bool {
  db::has_missing_meta(conn, root).unwrap_or(false)
    || db::has_missing_image_dimensions(conn, root).unwrap_or(false)
    || db::has_video_missing_duration(conn, root).unwrap_or(false)
    || db::has_live_missing_playback(conn, root).unwrap_or(false)
    || db::has_video_missing_playback(conn, root).unwrap_or(false)
}

/// 对「已有缩略图但缺元数据」的行回填
fn backfill_missing_meta(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  root: &str,
  cancel: &ScanCancelToken,
  still_current: &(dyn Fn() -> bool + Sync),
) {
  let Ok(paths) = db::list_paths_missing_meta(conn, root) else {
    return;
  };
  for chunk in paths.chunks(META_DB_FLUSH) {
    if !still_current() || cancel.is_cancelled() {
      return;
    }
    persist_meta_for_paths(app, conn, chunk);
  }
  backfill_missing_image_dimensions(app, conn, root, cancel, still_current);
}

/// 将已探测的图片尺寸写入 DB 并推送事件
fn persist_image_dimensions_batch(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  updates: &[(String, u32, u32)],
) {
  if updates.is_empty() {
    return;
  }
  let _ = db::update_dimensions_batch(conn, updates);
  for (path, w, h) in updates {
    emit_thumb_ready(
      app,
      path,
      None,
      None,
      None,
      None,
      None,
      None,
      Some(*w),
      Some(*h),
      None,
    );
  }
}

/// 非视频缺尺寸：轻量 `image_dimensions` + 分批发写库
fn backfill_missing_image_dimensions(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  root: &str,
  cancel: &ScanCancelToken,
  still_current: &(dyn Fn() -> bool + Sync),
) {
  let Ok(paths) = db::list_paths_missing_image_dimensions(conn, root) else {
    return;
  };
  let mut updates: Vec<(String, u32, u32)> = Vec::with_capacity(DIMENSIONS_DB_FLUSH);
  for path in paths {
    if !still_current() || cancel.is_cancelled() {
      persist_image_dimensions_batch(app, conn, &updates);
      return;
    }
    // 优先文件头；HEIC 读不到时用已落盘的全尺寸预览 JPEG，避免为尺寸再解一遍
    let header = image::image_dimensions(std::path::Path::new(&path)).ok();
    let (w, h) = if let Some(dim) = header {
      dim
    } else {
      let preview = db::get_media_companion_paths(conn, &path)
        .ok()
        .and_then(|(_, preview, _, _)| preview)
        .unwrap_or_default();
      let Ok(dim) = image::image_dimensions(std::path::Path::new(&preview)) else {
        continue;
      };
      dim
    };
    if w == 0 || h == 0 {
      continue;
    }
    updates.push((path, w, h));
    if updates.len() >= DIMENSIONS_DB_FLUSH {
      persist_image_dimensions_batch(app, conn, &updates);
      updates.clear();
    }
  }
  persist_image_dimensions_batch(app, conn, &updates);
}

/// 探测结果分批发写库（取消时也须调用，避免时长阶段整段丢失）
fn persist_video_probe_batch(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  probed: &[(String, u64, Option<u32>, Option<u32>)],
) {
  if probed.is_empty() {
    return;
  }
  let durations: Vec<(String, u64)> = probed
    .iter()
    .map(|(p, d, _, _)| (p.clone(), *d))
    .collect();
  let _ = db::update_duration_batch(conn, &durations);
  let dims: Vec<(String, u32, u32)> = probed
    .iter()
    .filter_map(|(p, _, w, h)| Some((p.clone(), (*w)?, (*h)?)))
    .collect();
  if !dims.is_empty() {
    let _ = db::update_dimensions_batch(conn, &dims);
  }
  for (path, duration, width, height) in probed {
    emit_video_probe_ready(app, path, *duration, *width, *height);
  }
}

/// 普通视频补时长：并行 ffmpeg 探测（顺带拿真实分辨率），分批发写库
/// @note 探测失败写 0 占位，文件未变更前不再重试；无 ffmpeg 时整段跳过、保持 NULL 待下次
fn backfill_video_duration(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  root: &str,
  probe_bin: Option<&Path>,
  cancel: &ScanCancelToken,
  still_current: &(dyn Fn() -> bool + Sync),
) {
  let Some(probe) = probe_bin else {
    return;
  };
  let Ok(paths) = db::list_videos_missing_duration(conn, root) else {
    return;
  };
  if paths.is_empty() {
    return;
  }

  let probe_path = probe.to_path_buf();
  for paths_batch in paths.chunks(VIDEO_PROBE_DB_FLUSH) {
    if !still_current() || cancel.is_cancelled() {
      return;
    }
    let parallelism = VIDEO_PROBE_PARALLEL.min(paths_batch.len()).max(1);
    let worker_chunk = paths_batch.len().div_ceil(parallelism);
    let token = cancel.clone();
    let mut batch: Vec<(String, u64, Option<u32>, Option<u32>)> =
      Vec::with_capacity(paths_batch.len());
    std::thread::scope(|s| {
      let handles: Vec<_> = paths_batch
        .chunks(worker_chunk)
        .map(|chunk| {
          let token = token.clone();
          let probe_path = probe_path.clone();
          let chunk: Vec<String> = chunk.to_vec();
          s.spawn(move || {
            let mut out = Vec::with_capacity(chunk.len());
            for path in chunk {
              if token.is_cancelled() {
                break;
              }
              let info =
                ffmpeg::probe_video_stream_info(probe_path.as_path(), Path::new(&path));
              let duration = info.as_ref().and_then(|i| i.duration_ms).unwrap_or(0);
              let (width, height) = info
                .map(|i| (i.width, i.height))
                .unwrap_or((None, None));
              out.push((path, duration, width, height));
            }
            out
          })
        })
        .collect();
      for handle in handles {
        batch.extend(handle.join().unwrap_or_default());
      }
    });
    persist_video_probe_batch(app, conn, &batch);
  }
}

/// 收集需预热播放代理的 Live：(still_path, mov_path)
fn live_proxy_jobs(conn: &rusqlite::Connection, root: &str) -> Vec<(String, String)> {
  db::list_live_missing_playback(conn, root).unwrap_or_default()
}

/// 为单个视频生成或复用 `_play.mp4`；H.264 且非 MOV 时直接返回源路径（表示无需代理）
fn resolve_playback_source(
  ffmpeg_bin: Option<&Path>,
  probe_bin: Option<&Path>,
  cache_dir: &Path,
  source: &str,
) -> Option<String> {
  let ext = Path::new(source)
    .extension()
    .and_then(|e| e.to_str())
    .unwrap_or("")
    .to_lowercase();
  if !ffmpeg::prefer_playback_proxy(&ext) {
    if let Some(probe) = probe_bin {
      if let Some(codec) = ffmpeg::probe_video_codec(probe, Path::new(source)) {
        if !ffmpeg::needs_playback_transcode(&codec) {
          return Some(source.to_string());
        }
      } else {
        // 探测失败不转码，也不把源路径记成可播，留给下次
        return None;
      }
    }
  }
  ensure_live_proxy_file(ffmpeg_bin, cache_dir, source)
}

/// 为单个 mov / HEVC 生成或复用 `_play.mp4` 代理路径
fn ensure_live_proxy_file(
  ffmpeg_bin: Option<&Path>,
  cache_dir: &Path,
  mov_path: &str,
) -> Option<String> {
  if let Some(cached) = thumbnail::probe_playback_cache(cache_dir, mov_path) {
    return Some(cached);
  }
  let ffmpeg = ffmpeg_bin?;
  let mov = Path::new(mov_path);
  let modified = std::fs::metadata(mov)
    .ok()
    .and_then(|m| m.modified().ok())
    .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0);
  let cache_file = thumbnail::playback_cache_file(cache_dir, mov_path, modified);
  let partial = cache_file.with_extension("mp4.partial");
  if !ffmpeg::transcode_for_web_playback(ffmpeg, mov, &partial) {
    let _ = std::fs::remove_file(&partial);
    return None;
  }
  // 单飞等待方可能没有自己的 partial，成品已由先到的进程改名
  if cache_file.is_file()
    && std::fs::metadata(&cache_file).map(|m| m.len() > 0).unwrap_or(false)
  {
    let _ = std::fs::remove_file(&partial);
    return Some(cache_file.to_string_lossy().into_owned());
  }
  let partial_ok = std::fs::metadata(&partial).map(|m| m.len() > 0).unwrap_or(false);
  if !partial_ok {
    return None;
  }
  if cache_file.is_file() {
    let _ = std::fs::remove_file(&cache_file);
  }
  if std::fs::rename(&partial, &cache_file).is_err() {
    let _ = std::fs::remove_file(&partial);
    return None;
  }
  Some(cache_file.to_string_lossy().into_owned())
}

/// 播放代理预热结果落库 + 推送（段末/取消后均需调用）
fn flush_playback_prewarm_batch(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  ok: &[(String, String, String)],
  failed: &[String],
) {
  if ok.is_empty() && failed.is_empty() {
    return;
  }
  let playback_batch: Vec<(String, String)> = ok
    .iter()
    .map(|(_, mov, proxy)| (mov.clone(), proxy.clone()))
    .collect();
  if !playback_batch.is_empty() {
    let _ = db::update_playback_path_batch(conn, &playback_batch);
  }
  for path in failed {
    let _ = db::mark_thumb_failed(conn, path);
  }
  for (still_path, _, proxy) in ok {
    emit_thumb_ready(
      app,
      still_path,
      None,
      None,
      None,
      None,
      None,
      None,
      None,
      None,
      Some(proxy.clone()),
    );
  }
}

/// 实况 MOV 与普通 HEVC 的播放代理后台预热（限并发，不挡宫格）
/// @note 邻项插在每条扫描任务之前；H.264 非 MOV 把源路径写入 playback_path，避免反复探测
fn prewarm_live_playback(
  app: &AppHandle,
  conn: &rusqlite::Connection,
  root: &str,
  cache_dir: &Path,
  ffmpeg_bin: Option<&Path>,
  probe_bin: Option<&Path>,
  cancel: &ScanCancelToken,
  still_current: &(dyn Fn() -> bool + Sync),
) {
  let mut jobs = live_proxy_jobs(conn, root);
  if let Ok(videos) = db::list_videos_missing_playback(conn, root) {
    for path in videos {
      jobs.push((path.clone(), path));
    }
  }
  if jobs.is_empty() {
    return;
  }
  let total = u32::try_from(jobs.len()).unwrap_or(u32::MAX);
  if still_current() {
    emit_scan_progress(app, "live-proxy", 0, total);
  }

  let done_counter = AtomicU32::new(0);
  let done_ref = &done_counter;

  ffmpeg::set_prewarm_active(true);
  for segment in jobs.chunks(PLAYBACK_PREWARM_SEGMENT) {
    if !still_current() || cancel.is_cancelled() {
      break;
    }
    let parallelism = ffmpeg::transcode_parallelism(segment.len());
    let chunk_size = segment.len().div_ceil(parallelism);
    let mut seg_ok: Vec<(String, String, String)> = Vec::new();
    let mut seg_bad: Vec<String> = Vec::new();
    std::thread::scope(|s| {
      let handles: Vec<_> = segment
        .chunks(chunk_size)
        .map(|chunk| {
          let token = cancel.clone();
          let app_progress = app.clone();
          s.spawn(move || {
            let mut ok: Vec<(String, String, String)> = Vec::new();
            let mut bad: Vec<String> = Vec::new();
            let mut rest = chunk.to_vec();
            loop {
              if token.is_cancelled() {
                break;
              }
              if let Some(nudged) = ffmpeg::pop_playback_nudge() {
                if let Some(proxy) =
                  resolve_playback_source(ffmpeg_bin, probe_bin, cache_dir, &nudged)
                {
                  ok.push((nudged.clone(), nudged, proxy));
                } else {
                  bad.push(nudged);
                }
                continue;
              }
              let Some((still_path, mov_path)) = rest.pop() else {
                break;
              };
              if let Some(proxy) =
                resolve_playback_source(ffmpeg_bin, probe_bin, cache_dir, &mov_path)
              {
                ok.push((still_path, mov_path, proxy));
              } else {
                bad.push(still_path);
              }
              let done = done_ref.fetch_add(1, Ordering::Relaxed) + 1;
              if still_current() {
                emit_scan_progress(&app_progress, "live-proxy", done, total);
              }
            }
            (ok, bad)
          })
        })
        .collect();
      for handle in handles {
        let (ok, bad) = handle.join().unwrap_or_default();
        seg_ok.extend(ok);
        seg_bad.extend(bad);
      }
    });
  flush_playback_prewarm_batch(app, conn, &seg_ok, &seg_bad);
  }
  ffmpeg::set_prewarm_active(false);

  if !still_current() || cancel.is_cancelled() {
    return;
  }

  emit_scan_progress(app, "live-proxy", total, total);
}

/// 支持的图片扩展名
const IMAGE_EXTS: &[&str] = &[
  "jpg", "jpeg", "png", "gif", "webp", "bmp", "heic", "heif", "tiff", "tif", "svg", "avif",
];

/// 支持的视频扩展名
const VIDEO_EXTS: &[&str] = &[
  "mp4", "mov", "avi", "mkv", "webm", "flv", "wmv", "m4v", "3gp", "mpeg", "mpg",
];

pub(crate) const SKIP_DIRS: &[&str] = &[
  ".git",
  "node_modules",
  "$RECYCLE.BIN",
  "System Volume Information",
  ".DS_Store",
  "__pycache__",
  ".cache",
  ".thumbnails",
  "Thumbs.db",
];

/// 同步落盘目录下异物子目录名；收容 Walk 跳过，discover **仍扫描**以便目录树/宫格可见
const SYNC_PENDING_DIR: &str = "pending";

/**
 * 指定同步落盘目录内：非本源命名的媒体移入 `pending/`（失败只打日志，不中断扫描）
 * @note `is_owned` 判定同步产物文件名；iCloud / QQ 空间各自传入
 */
fn quarantine_nonsync_in_output_dir(sync_dir: &Path, is_owned: fn(&str) -> bool) {
  if !sync_dir.is_dir() {
    return;
  }
  let pending_dir = sync_dir.join(SYNC_PENDING_DIR);
  let mut to_move: Vec<PathBuf> = Vec::new();

  for entry in WalkDir::new(sync_dir)
    .min_depth(1)
    .into_iter()
    .filter_entry(|e| {
      if e.file_type().is_dir() {
        let name = e.file_name().to_string_lossy();
        // 收容阶段跳过 pending + 通用 SKIP，避免把已隔离文件再挪一次
        name.as_ref() != SYNC_PENDING_DIR && !SKIP_DIRS.contains(&name.as_ref())
      } else {
        true
      }
    })
    .filter_map(|e| e.ok())
  {
    if !entry.file_type().is_file() {
      continue;
    }
    let path = entry.path();
    let ext = get_ext(path);
    if !is_image(&ext) && !is_video(&ext) {
      continue;
    }
    let name = path
      .file_name()
      .and_then(|n| n.to_str())
      .unwrap_or_default();
    if is_owned(name) {
      continue;
    }
    to_move.push(path.to_path_buf());
  }

  if to_move.is_empty() {
    return;
  }
  if let Err(e) = std::fs::create_dir_all(&pending_dir) {
    log::warn!(
      "album: create sync pending dir failed ({}): {e}",
      pending_dir.display()
    );
    return;
  }

  for src in to_move {
    let Some(file_name) = src.file_name().map(|n| n.to_owned()) else {
      continue;
    };
    let mut dest = pending_dir.join(&file_name);
    if dest.exists() {
      // 冲突：加时间戳后缀，避免覆盖用户已收容文件
      let stem = Path::new(&file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
      let ext = Path::new(&file_name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("bin");
      let ts = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
      dest = pending_dir.join(format!("{stem}_{ts}.{ext}"));
    }
    match std::fs::rename(&src, &dest) {
      Ok(()) => log::info!(
        "album: quarantined nonsync media {} → {}",
        src.display(),
        dest.display()
      ),
      Err(e) => log::warn!(
        "album: quarantine move failed {} → {}: {e}",
        src.display(),
        dest.display()
      ),
    }
  }
}

fn get_ext(path: &Path) -> String {
  path
    .extension()
    .and_then(|e| e.to_str())
    .map(|e| e.to_lowercase())
    .unwrap_or_default()
}

fn is_image(ext: &str) -> bool {
  IMAGE_EXTS.contains(&ext)
}

fn is_video(ext: &str) -> bool {
  VIDEO_EXTS.contains(&ext)
}

/// 一次性读取文件大小与修改时间（合并单次 metadata 系统调用，避免每文件两次 syscall）
fn file_meta(path: &Path) -> (u64, i64) {
  match std::fs::metadata(path) {
    Ok(m) => (
      m.len(),
      m.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0),
    ),
    Err(_) => (0, 0),
  }
}

fn file_stem_lower(name: &str) -> String {
  Path::new(name)
    .file_stem()
    .and_then(|s| s.to_str())
    .unwrap_or("")
    .to_lowercase()
}

const LIVE_MOV_STEM_SUFFIXES: &[&str] = &["_hevc", "_heic", "_mov"];

fn mov_stem_to_image_stem(mov_stem: &str) -> String {
  let lower = mov_stem.to_lowercase();
  for suffix in LIVE_MOV_STEM_SUFFIXES {
    if lower.ends_with(suffix) && lower.len() > suffix.len() {
      return lower[..lower.len() - suffix.len()].to_string();
    }
  }
  lower
}

struct MovCandidate {
  path: String,
  /// 去扩展名后的完整 stem（小写）；同步/非同步同一规则
  stem: String,
}

/// 全 stem 匹配：完全相同，或 mov 去掉 `_hevc` / `_heic` / `_mov` 后与静帧相同
fn live_stems_match(image_stem: &str, mov_stem: &str) -> bool {
  if image_stem == mov_stem {
    return true;
  }
  mov_stem_to_image_stem(mov_stem) == image_stem
}

/**
 * 同目录 Live 配对：统一按去扩展名后的完整文件名 stem（同步与非同步相同）
 * @note 同步落盘 still/mov 共享 `{unix}_{apple8}_{id16}` stem，自然成对
 */
pub(crate) fn pair_live_photos(files: &mut Vec<MediaFile>) {
  let mov_candidates: Vec<MovCandidate> = files
    .iter()
    .filter(|f| f.ext == "mov")
    .map(|f| MovCandidate {
      path: f.path.clone(),
      stem: file_stem_lower(&f.name),
    })
    .collect();

  let mut consumed_movs: HashSet<String> = HashSet::new();

  for file in files.iter_mut() {
    if file.kind != MediaKind::Image {
      continue;
    }
    let image_stem = file_stem_lower(&file.name);

    let matched_mov = mov_candidates
      .iter()
      .filter(|m| !consumed_movs.contains(&m.path))
      .find(|m| live_stems_match(&image_stem, &m.stem));

    if let Some(mov) = matched_mov {
      file.kind = MediaKind::LivePhoto;
      file.video_path = Some(mov.path.clone());
      consumed_movs.insert(mov.path.clone());
    }
  }

  files.retain(|f| !(f.ext == "mov" && consumed_movs.contains(&f.path)));
}

fn thumbs_dir_for(album_dir: &Path) -> PathBuf {
  cache_dirs::thumbs_dir(cache_dirs::app_data_from_album_dir(album_dir))
}

fn preview_dir_for(album_dir: &Path) -> PathBuf {
  cache_dirs::preview_cache_dir(cache_dirs::app_data_from_album_dir(album_dir))
}

/// 第一阶段：发现文件并构建分组（含索引命中缓存路径）
pub fn discover_groups(
  app: &AppHandle,
  root: &str,
  album_dir: &Path,
) -> Result<Vec<MediaGroup>, String> {
  let root_path = PathBuf::from(root);
  if !root_path.exists() {
    return Err(format!("目录不存在: {}", root));
  }
  if !root_path.is_dir() {
    return Err(format!("不是目录: {}", root));
  }

  let conn = db::open_db(album_dir)?;
  // 清掉历史「大图/GIF 原路径当 thumb」脏数据，避免宫格 WebView 解码整图卡死
  let _ = db::scrub_unsafe_origin_thumbs(&conn);
  // scale-on-decode 上线后：超大图若已打满 fail 阈值会永久跳过，清计数允许再入队
  let _ = db::reset_exhausted_oversized_thumb_failures(&conn);
  let indexed = db::load_indexed_paths(&conn, root)?;
  let cache_dir = preview_dir_for(album_dir);

  // 各备份源输出目录：异物收容后再 WalkDir
  if let Some(sync_dir) = crate::icloud_sync::resolve_sync_output_dir(app) {
    quarantine_nonsync_in_output_dir(&sync_dir, crate::icloud_sync::is_sync_asset_filename);
  }
  if let Some(sync_dir) = crate::qzone_legacy::resolve_sync_output_dir(app) {
    quarantine_nonsync_in_output_dir(&sync_dir, crate::qzone_legacy::is_sync_asset_filename);
  }

  let mut dir_map: HashMap<PathBuf, Vec<MediaFile>> = HashMap::new();
  let mut discovered = 0u32;
  emit_scan_progress(app, "discover", 0, 0);

  for entry in WalkDir::new(&root_path)
    .min_depth(1)
    .into_iter()
    .filter_entry(|e| {
      if e.file_type().is_dir() {
        let name = e.file_name().to_string_lossy();
        !SKIP_DIRS.contains(&name.as_ref())
      } else {
        true
      }
    })
    .filter_map(|e| e.ok())
  {
    if !entry.file_type().is_file() {
      continue;
    }
    let path = entry.path();
    let ext = get_ext(path);
    if !is_image(&ext) && !is_video(&ext) {
      continue;
    }

    let parent = entry.path().parent().unwrap_or(&root_path).to_path_buf();
    let dir_files = dir_map.entry(parent.clone()).or_default();

    let name = path
      .file_name()
      .and_then(|n| n.to_str())
      .unwrap_or_default()
      .to_string();

    let file_path = path.to_string_lossy().to_string();
    let (size, modified) = file_meta(path);

    let mut thumb_path = None;
    let mut preview_path = None;
    let mut playback_path = None;
    let mut capture_at = None;
    let mut capture_at_source = None;
    let mut capture_at_probed = false;
    let mut camera = None;
    let mut width = None;
    let mut height = None;
    let mut duration_ms = None;
    if let Some(row) = indexed.get(&file_path) {
      if row.size == size && row.modified == modified {
        if row
          .thumb_path
          .as_ref()
          .is_some_and(|p| Path::new(p).is_file())
        {
          thumb_path = row.thumb_path.clone();
        }
        if row
          .preview_path
          .as_ref()
          .is_some_and(|p| Path::new(p).is_file())
        {
          preview_path = row.preview_path.clone();
        }
        if row
          .playback_path
          .as_ref()
          .is_some_and(|p| Path::new(p).is_file())
        {
          playback_path = row.playback_path.clone();
        }
        capture_at = row
          .capture_at
          .as_ref()
          .filter(|s| !s.trim().is_empty())
          .cloned();
        capture_at_source = row
          .capture_at_source
          .as_ref()
          .filter(|s| !s.trim().is_empty())
          .cloned();
        capture_at_probed = row.capture_at_probed;
        camera = row
          .camera
          .as_ref()
          .filter(|s| !s.trim().is_empty())
          .cloned();
        width = row.width.filter(|&v| v > 0);
        height = row.height.filter(|&v| v > 0);
        duration_ms = row.duration_ms;
      }
    }

    if playback_path.is_none() && is_video(&ext) {
      playback_path = thumbnail::probe_playback_cache(&cache_dir, &file_path);
    }

    // 小图优化：< 100KB 且像素不高、浏览器可显的栅格，直接用原图当缩略图
    // 跳过 webp 编码开销；HEIC/GIF/大像素禁止（WebView 会卡死）
    if thumb_path.is_none()
      && thumbnail::may_reuse_origin_as_thumb(&ext, path)
    {
      thumb_path = Some(file_path.clone());
    }

    let rel_dir = parent
      .strip_prefix(&root_path)
      .map(|p| {
        let s = p.to_string_lossy().replace('\\', "/");
        if s.is_empty() {
          ".".to_string()
        } else {
          s
        }
      })
      .unwrap_or_else(|_| ".".to_string());

    dir_files.push(MediaFile {
      path: file_path,
      name,
      kind: if is_image(&ext) {
        MediaKind::Image
      } else {
        MediaKind::Video
      },
      size,
      modified,
      ext,
      thumb_path,
      preview_path,
      playback_path,
      video_path: None,
      capture_at,
      capture_at_source,
      capture_at_probed,
      rel_dir,
      camera,
      width,
      height,
      duration_ms,
      origin: None,
      origin_asset_id: None,
      origin_account: None,
      origin_album: None,
      origin_filename: None,
      added_at: None,
      latitude: None,
      longitude: None,
    });
    discovered += 1;
    if discovered % 20 == 0 {
      emit_scan_progress(app, "discover", discovered, 0);
    }
  }

  emit_scan_progress(app, "discover", discovered, discovered);

  for files in dir_map.values_mut() {
    pair_live_photos(files);
    for file in files.iter_mut() {
      if file.kind == MediaKind::LivePhoto {
        if file.playback_path.is_none() {
          if let Some(ref mov_path) = file.video_path {
            file.playback_path = thumbnail::probe_playback_cache(&cache_dir, mov_path);
          }
        }
      }
    }
  }

  let root_basename = root_path
    .file_name()
    .and_then(|n| n.to_str())
    .unwrap_or(root)
    .to_string();

  let mut alive_paths: Vec<String> = Vec::new();

  let mut groups: Vec<MediaGroup> = dir_map
    .into_iter()
    .map(|(dir_path, files)| {
      for f in &files {
        alive_paths.push(f.path.clone());
      }
      let rel_path = dir_path
        .strip_prefix(&root_path)
        .map(|p| p.to_string_lossy().to_string())
        .unwrap_or_else(|_| ".".to_string());
      let dir_name = if rel_path == "." {
        root_basename.clone()
      } else {
        dir_path
          .file_name()
          .and_then(|n| n.to_str())
          .unwrap_or(&root_basename)
          .to_string()
      };
      MediaGroup {
        dir_name,
        dir_path: dir_path.to_string_lossy().to_string(),
        rel_path,
        files,
      }
    })
    .collect();

  groups.sort_by(|a, b| {
    if a.rel_path == "." {
      std::cmp::Ordering::Less
    } else if b.rel_path == "." {
      std::cmp::Ordering::Greater
    } else {
      a.rel_path.cmp(&b.rel_path)
    }
  });

  db::sync_media_index(&conn, album_dir, root, &groups, &alive_paths)?;
  // 纠正图库键是 best-effort：失败只记日志，不能拖垮扫描主流程
  for (source, sync_dir) in [
    ("icloud", crate::icloud_sync::resolve_sync_output_dir(app)),
    ("qzone", crate::qzone_legacy::resolve_sync_output_dir(app)),
  ] {
    let Some(sync_dir) = sync_dir else {
      continue;
    };
    match db::reconcile_sync_dir_origins(&conn, root, source, &sync_dir) {
      Ok(n) if n > 0 => log::info!("album scan: 按 {source} 输出目录纠正图库键 {n} 条"),
      Ok(_) => {}
      Err(e) => log::warn!("album scan: 按 {source} 输出目录纠正图库键失败: {e}"),
    }
  }
  db::backfill_local_origin(&conn, root)?;

  // discover 构造行 origin 恒为 None（保留 upsert COALESCE）；回填后回读再补本地键
  let mut identity_stmt = conn
    .prepare("SELECT path, origin, origin_account FROM media WHERE root = ?1")
    .map_err(|e| format!("准备图库身份查询失败: {e}"))?;
  let identities: HashMap<String, (Option<String>, Option<String>)> = identity_stmt
    .query_map(params![root], |row| {
      let path: String = row.get(0)?;
      let origin: Option<String> = row.get(1)?;
      let origin = origin.filter(|s| !s.trim().is_empty());
      let origin_account: Option<String> = row.get(2)?;
      let origin_account = origin_account.filter(|s| !s.trim().is_empty());
      Ok((path, (origin, origin_account)))
    })
    .map_err(|e| format!("查询图库身份失败: {e}"))?
    .filter_map(|r| r.ok())
    .collect();

  for group in &mut groups {
    for file in &mut group.files {
      if let Some((origin, origin_account)) = identities.get(&file.path) {
        file.origin = origin.clone();
        file.origin_account = origin_account.clone();
      }
      let origin_empty = file
        .origin
        .as_ref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true);
      let account_empty = file
        .origin_account
        .as_ref()
        .map(|s| s.trim().is_empty())
        .unwrap_or(true);
      if origin_empty && account_empty {
        file.origin = Some("local".to_string());
        file.origin_account = Some("_local".to_string());
      }
    }
  }

  Ok(groups)
}

/// 缩略图 pipeline 批量写库；被取消 epoch 时也必须 flush，刷新后才能只排队剩余项
fn flush_thumb_pipeline_writes(
  app: &AppHandle,
  conn: Option<&rusqlite::Connection>,
  update_buf: &mut Vec<(String, Option<String>, Option<String>, Option<u32>, Option<u32>)>,
  meta_buf: &mut Vec<String>,
  fail_buf: &mut Vec<String>,
) {
  let Some(conn) = conn else {
    update_buf.clear();
    meta_buf.clear();
    fail_buf.clear();
    return;
  };
  if !update_buf.is_empty() {
    let _ = db::update_cache_paths_batch(conn, update_buf);
    persist_meta_for_paths(app, conn, meta_buf);
    update_buf.clear();
    meta_buf.clear();
  }
  if !fail_buf.is_empty() {
    for p in fail_buf.iter() {
      let _ = db::mark_thumb_failed(conn, p);
    }
    fail_buf.clear();
  }
}

/// 第二阶段：后台生成缺失缩略图，逐条推送事件
/// `pipeline_epoch` / `my_epoch`：被新扫描取代后立刻停止写库与 emit，避免超时残留任务污染
/// `thumb_pending`：与同步入队共享；本轮会 seed 后循环 drain，避免「同步追加却开第二条管线」
pub fn run_thumbnail_pipeline(
  app: AppHandle,
  root: String,
  album_dir: PathBuf,
  ffmpeg_bin: Option<PathBuf>,
  groups: Vec<MediaGroup>,
  cancel: ScanCancelToken,
  pipeline_epoch: Arc<AtomicU64>,
  my_epoch: u64,
  thumb_pending: Arc<super::thumb_ingress::ThumbPending>,
) {
  let still_current = || pipeline_epoch.load(Ordering::SeqCst) == my_epoch;

  let thumbs_dir = thumbs_dir_for(&album_dir);
  let preview_dir = preview_dir_for(&album_dir);
  let conn = db::open_db(&album_dir).ok();
  let fail_counts = conn
    .as_ref()
    .and_then(|c| db::load_fail_counts(c, &root).ok())
    .unwrap_or_default();

  // scan 缺图 + 已在 pending 的同步 path 合并进共享队列
  {
    let mut seed: Vec<String> = Vec::new();
    for group in &groups {
      for file in &group.files {
        if *fail_counts.get(&file.path).unwrap_or(&0) >= db::FAIL_THRESHOLD {
          continue;
        }
        let needs_thumb = file.thumb_path.is_none();
        let needs_preview =
          thumbnail::is_heif_ext(&file.ext) && file.preview_path.is_none();
        if needs_thumb || needs_preview {
          seed.push(file.path.clone());
        }
      }
    }
    thumb_pending.extend(seed);
  }

  let mut emitted_progress_total = false;
  let mut thumbs_attempted: u32 = 0;
  let mut thumbs_failed: u32 = 0;

  loop {
    if !still_current() || cancel.is_cancelled() {
      return;
    }
    let pending = thumb_pending.take_all();
    if pending.is_empty() {
      break;
    }

    let batch_len = u32::try_from(pending.len()).unwrap_or(u32::MAX);
    thumbs_attempted = thumbs_attempted.saturating_add(batch_len);
    let thumb_total = thumbs_attempted;
    if still_current() && !emitted_progress_total {
      emit_scan_progress(&app, "thumbnails", 0, thumb_total);
      emitted_progress_total = true;
    } else if still_current() {
      // pending 追加（如刷新时旧管线仍在跑）后刷新 total，便于进度条与收尾 failed 对齐
      let done = thumbs_attempted.saturating_sub(batch_len);
      emit_scan_progress(&app, "thumbnails", done, thumb_total);
    }

    let done_counter = AtomicU32::new(0);
    let app_progress = app.clone();
    let epoch_for_progress = Arc::clone(&pipeline_epoch);
    let on_progress = Arc::new(move |done: u32, total: u32| {
      if epoch_for_progress.load(Ordering::SeqCst) == my_epoch {
        emit_scan_progress(&app_progress, "thumbnails", done, total);
      }
    });

    let outcomes = thumbnail::generate_thumbnails_batch_with_progress(
      &pending,
      &thumbs_dir,
      &preview_dir,
      super::types::ALBUM_THUMB_GENERATE_SIZE,
      ffmpeg_bin.as_deref(),
      on_progress,
      &done_counter,
      &cancel,
    );

    let batch_flush = THUMB_CACHE_DB_FLUSH;
    let mut update_buf: Vec<(String, Option<String>, Option<String>, Option<u32>, Option<u32>)> =
      Vec::with_capacity(batch_flush);
    let mut meta_buf: Vec<String> = Vec::with_capacity(batch_flush);
    let mut fail_buf: Vec<String> = Vec::with_capacity(batch_flush);

    for (path, outcome) in pending.into_iter().zip(outcomes.into_iter()) {
      if !still_current() {
        flush_thumb_pipeline_writes(&app, conn.as_ref(), &mut update_buf, &mut meta_buf, &mut fail_buf);
        return;
      }
      if outcome.cancelled {
        continue;
      }
      if outcome.thumb_path.is_some() || outcome.preview_path.is_some() {
        let thumb_path = outcome.thumb_path.clone();
        let preview_path = outcome.preview_path.clone();
        let width = outcome.width;
        let height = outcome.height;
        update_buf.push((
          path.clone(),
          thumb_path.clone(),
          preview_path.clone(),
          width,
          height,
        ));
        meta_buf.push(path.clone());
        emit_thumb_ready(
          &app,
          &path,
          thumb_path,
          preview_path,
          None,
          None,
          None,
          None,
          width,
          height,
          None,
        );
      } else {
        fail_buf.push(path.clone());
        thumbs_failed = thumbs_failed.saturating_add(1);
        emit_thumb_ready(
          &app, &path, None, None, None, None, None, None, None, None, None,
        );
      }

      let flush_updates = update_buf.len() >= batch_flush;
      let flush_fails = fail_buf.len() >= batch_flush;
      if flush_updates || flush_fails {
        flush_thumb_pipeline_writes(&app, conn.as_ref(), &mut update_buf, &mut meta_buf, &mut fail_buf);
        if !still_current() {
          return;
        }
      }
    }
    if !still_current() {
      flush_thumb_pipeline_writes(&app, conn.as_ref(), &mut update_buf, &mut meta_buf, &mut fail_buf);
      return;
    }
    flush_thumb_pipeline_writes(&app, conn.as_ref(), &mut update_buf, &mut meta_buf, &mut fail_buf);
    // 本批结束后若同步又追加了 pending → 继续 drain，不新开管线
  }

  // 缩略图阶段收尾：带 failed，前端最多 toast 一次（大图禁止回退后会走占位）
  if still_current() && thumbs_attempted > 0 {
    emit_scan_progress_ex(
      &app,
      "thumbnails",
      thumbs_attempted,
      thumbs_attempted,
      Some(thumbs_failed),
    );
  }

  if still_current() {
    if let Some(conn) = &conn {
      if has_post_thumb_work(conn, &root) {
        backfill_missing_meta(&app, conn, &root, &cancel, &still_current);
        // 时长探测轻量，排在 Live 重转码之前，宫格角标尽早出现
        let probe_bin = ffmpeg::resolve_ffmpeg_binary(&app);
        backfill_video_duration(
          &app,
          conn,
          &root,
          probe_bin.as_deref(),
          &cancel,
          &still_current,
        );
        prewarm_live_playback(
          &app,
          conn,
          &root,
          &preview_dir,
          ffmpeg_bin.as_deref(),
          probe_bin.as_deref(),
          &cancel,
          &still_current,
        );
      }
    }
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  fn image_file(name: &str) -> MediaFile {
    MediaFile {
      path: format!("/tmp/{name}"),
      name: name.to_string(),
      kind: MediaKind::Image,
      size: 1,
      modified: 0,
      ext: name.rsplit('.').next().unwrap_or("jpg").to_lowercase(),
      thumb_path: None,
      preview_path: None,
      playback_path: None,
      video_path: None,
      capture_at: None,
      capture_at_source: None,
      capture_at_probed: false,
      rel_dir: ".".to_string(),
      camera: None,
      width: None,
      height: None,
      duration_ms: None,
      origin: None,
      origin_asset_id: None,
      origin_account: None,
      origin_album: None,
      origin_filename: None,
      added_at: None,
      latitude: None,
      longitude: None,
    }
  }

  fn mov_file(name: &str) -> MediaFile {
    MediaFile {
      path: format!("/tmp/{name}"),
      name: name.to_string(),
      kind: MediaKind::Video,
      size: 1,
      modified: 0,
      ext: "mov".to_string(),
      thumb_path: None,
      preview_path: None,
      playback_path: None,
      video_path: None,
      capture_at: None,
      capture_at_source: None,
      capture_at_probed: false,
      rel_dir: ".".to_string(),
      camera: None,
      width: None,
      height: None,
      duration_ms: None,
      origin: None,
      origin_asset_id: None,
      origin_account: None,
      origin_album: None,
      origin_filename: None,
      added_at: None,
      latitude: None,
      longitude: None,
    }
  }

  #[test]
  fn pair_same_stem_heic_mov() {
    let mut files = vec![image_file("IMG_1234.HEIC"), mov_file("IMG_1234.MOV")];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::LivePhoto);
  }

  #[test]
  fn pair_icloudpd_hevc_suffix_mov() {
    let mut files = vec![image_file("IMG_1234.HEIC"), mov_file("IMG_1234_HEVC.MOV")];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::LivePhoto);
  }

  #[test]
  fn pair_icloudpd_heic_suffix_mov() {
    let mut files = vec![image_file("IMG_5678.HEIC"), mov_file("IMG_5678_HEIC.MOV")];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::LivePhoto);
  }

  #[test]
  fn pair_unmigrated_index_names_via_hevc_stem_rule() {
    // 全 stem + _HEVC 归一（与是否同步落盘无关）
    let mut files = vec![
      image_file("00003_IMG_0027.HEIC"),
      mov_file("00003_IMG_0027_HEVC.MOV"),
    ];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::LivePhoto);
  }

  #[test]
  fn pair_sync_format_by_shared_full_stem() {
    use crate::icloud_sync::naming::sync_asset_filename;
    use crate::icloud_sync::types::AssetPart;
    let still = sync_asset_filename(
      Some("2024-01-15T12:30:45Z"),
      "LIVE1",
      "x.HEIC",
      AssetPart::Still,
    );
    let mov = sync_asset_filename(
      Some("2024-01-15T12:30:45Z"),
      "LIVE1",
      "x.HEIC",
      AssetPart::Mov,
    );
    let mut files = vec![image_file(&still), mov_file(&mov)];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::LivePhoto);
  }

  #[test]
  fn different_sync_stems_do_not_pair() {
    use crate::icloud_sync::naming::sync_asset_filename;
    use crate::icloud_sync::types::AssetPart;
    let still = sync_asset_filename(
      Some("2024-01-15T12:30:45Z"),
      "PHOTO_A",
      "a.HEIC",
      AssetPart::Still,
    );
    let mov = sync_asset_filename(
      Some("2024-01-15T12:30:45Z"),
      "CLIP_B",
      "b.HEIC",
      AssetPart::Mov,
    );
    let mut files = vec![image_file(&still), mov_file(&mov)];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 2);
    assert_eq!(files[0].kind, MediaKind::Image);
    assert_eq!(files[1].kind, MediaKind::Video);
  }

  #[test]
  fn standalone_mov_stays_as_video() {
    let mut files = vec![mov_file("00004_clip.MOV")];
    pair_live_photos(&mut files);
    assert_eq!(files.len(), 1);
    assert_eq!(files[0].kind, MediaKind::Video);
  }
}
