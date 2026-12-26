//! 本地相册
//! 职责：扫描本地目录媒体文件、按子目录分组、识别实况照片；后台缩略图与增量索引
//! 适用：admin CS（Tauri）个人工具

mod content_hash;
mod media_meta;
pub(crate) mod cache_dirs;
pub(crate) mod db;
mod duplicates;
pub mod copy_save;
mod exif_write;
pub(crate) mod ffmpeg;
mod fs_delete;
pub(crate) mod heic_decode;
mod scan_state;
mod scanner;
pub(crate) mod settings;
pub(crate) mod thumbnail;
mod thumb_ingress;
pub(crate) mod types;
mod watcher;

pub use types::{AlbumSettings, DuplicateGroup, MediaGroup, PreviewCacheStats};
/// 同步落盘后静默写入 media.db（不出图；刷新 album_scan 再出图）
pub use thumb_ingress::enqueue_thumbs_from_sync;

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use scan_state::ScanCancelToken;
use settings::album_dir;
use tauri::{AppHandle, State};
use thumb_ingress::ThumbPending;
use watcher::start_watching;

use fs_delete::{
  collect_derived_cache_paths, is_within_any_root, purge_derived_cache_paths, trash_original_file,
};

/// 相册运行时状态：扫描取消令牌、文件监听器、后台缩略图任务句柄、写副作用世代
pub struct AlbumState {
  cancel: ScanCancelToken,
  watcher: Option<notify::RecommendedWatcher>,
  pipeline: Option<tokio::task::JoinHandle<()>>,
  /// 每次新扫描递增；旧 pipeline 写库/emit 前校验，过期则丢弃（覆盖 30s 超时残留任务）
  pipeline_epoch: Arc<AtomicU64>,
  /// 根目录自上次 scan 后是否有变动；watcher 落到 true，scan 命中 false 时跳过 WalkDir 走 DB 缓存
  dirty: Arc<AtomicBool>,
  /// 上一次扫描的根目录，切目录时强制全量 discover（dirty 是进程级单标志，不跟 root 绑定）
  last_root: String,
  /// 与同步共享的待出图路径；入队只追加，不因此 cancel 管线
  thumb_pending: Arc<ThumbPending>,
}

impl AlbumState {
  pub fn new() -> Self {
    Self {
      cancel: ScanCancelToken::default(),
      watcher: None,
      pipeline: None,
      pipeline_epoch: Arc::new(AtomicU64::new(0)),
      // 首次必须全扫，初始化为 true
      dirty: Arc::new(AtomicBool::new(true)),
      last_root: String::new(),
      thumb_pending: Arc::new(ThumbPending::new()),
    }
  }
}

/// 读取相册设置
#[tauri::command]
pub async fn album_get_settings(app: AppHandle) -> Result<AlbumSettings, String> {
  tokio::task::spawn_blocking(move || settings::load_settings(&app))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

/// 把当前相册根目录加入资源协议允许范围（相册根可配置在任意磁盘，静态 scope 写不全）
pub(crate) fn allow_asset_album_root(app: &AppHandle) {
  use tauri::Manager;
  let root = settings::load_settings(app)
    .map(|s| s.root_dir.trim().to_string())
    .unwrap_or_default();
  if root.is_empty() {
    return;
  }
  if let Err(e) = app.asset_protocol_scope().allow_directory(&root, true) {
    log::warn!("album: 资源协议放行相册目录失败 {root}: {e}");
  }
}

/// 保存相册设置
#[tauri::command]
pub async fn album_save_settings(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
  settings: AlbumSettings,
) -> Result<(), String> {
  // rootDir 变化时强制下次 scan 走全量 discover（不跟 dirty 绑定）
  let app_for_scope = app.clone();
  let root_changed = tokio::task::spawn_blocking(move || {
    let root_changed = settings::load_settings(&app)
      .map(|old| old.root_dir != settings.root_dir)
      .unwrap_or(false);
    settings::save_settings(&app, &settings)?;
    if root_changed {
      log::info!("album.scan: root dir changed");
    } else {
      log::info!("album.scan: settings saved");
    }
    Ok::<bool, String>(root_changed)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))??;

  if root_changed {
    if let Ok(mut guard) = state.lock() {
      guard.dirty.store(true, Ordering::SeqCst);
      guard.last_root.clear();
    }
  }
  allow_asset_album_root(&app_for_scope);
  Ok(())
}

/// 取消进行中的缩略图后台任务
#[tauri::command]
pub async fn album_cancel_scan(state: State<'_, Mutex<AlbumState>>) -> Result<(), String> {
  state.lock().map_err(|e| format!("锁失败: {e}"))?.cancel.cancel();
  log::info!("album.scan: cancel requested");
  Ok(())
}

/// 扫描根目录：先返回文件列表，缩略图后台生成并通过事件推送
/// `force=true` 跳过 dirty 检查走全量 discover（用户手动刷新时传）
#[tauri::command]
pub async fn album_scan(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
  root: String,
  force: Option<bool>,
) -> Result<Vec<MediaGroup>, String> {
  let album_data_dir = album_dir(&app)?;
  let force = force.unwrap_or(false);
  log::info!("album.scan: start force={force}");

  let (dirty_flag, root_changed) = {
    let guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
    // last_root 为空（首次 / 设置改 root 后清空）或与当前 root 不同 → 全量 discover
    let root_changed = guard.last_root != root;
    (Arc::clone(&guard.dirty), root_changed)
  };

  let need_full_discover = force
    || root_changed
    || dirty_flag.load(Ordering::SeqCst);

  let ffmpeg_bin = ffmpeg::resolve_ffmpeg_binary(&app);
  if let Some(path) = &ffmpeg_bin {
    log::debug!("album: HEIC decode via ffmpeg ({})", path.display());
  } else {
    log::warn!(
      "album: ffmpeg 未找到，HEIC 将回退 WIC/sips；开发环境请运行: pnpm run cs:ffmpeg-fetch"
    );
  }

  let sweep_dir = album_data_dir.clone();
  let _ = tokio::task::spawn_blocking(move || {
    let Ok(conn) = db::open_db(&sweep_dir) else {
      return;
    };
    let Ok(referenced) = db::list_referenced_cache_paths(&conn) else {
      return;
    };
    fs_delete::sweep_orphan_caches(&sweep_dir, &referenced);
  })
  .await;

  // 全量路径：先认领当前 dirty（cancel/wait 期间 watcher 再置脏仍留给下次），再停旧 pipeline
  if need_full_discover {
    dirty_flag.store(false, Ordering::SeqCst);
  }

  // 仅在即将启动新 pipeline 时分配 epoch/token；cache_hit 且旧任务仍在跑则两者都不动
  // full_discover：wait 前同一次 lock 完成 cancel+take+bump+token（不可跨 await 持锁）
  let pipeline_slot: Option<(Arc<AtomicU64>, u64, ScanCancelToken)> = if need_full_discover {
    let (old_pipeline, pipeline_epoch, my_epoch, cancel) = {
      let mut guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
      guard.cancel.cancel();
      let old = guard.pipeline.take();
      let my_epoch = guard.pipeline_epoch.fetch_add(1, Ordering::SeqCst) + 1;
      let token = ScanCancelToken::default();
      guard.cancel = token.clone();
      (old, Arc::clone(&guard.pipeline_epoch), my_epoch, token)
    };
    if let Some(handle) = old_pipeline {
      let wait = Duration::from_secs(ffmpeg::FFMPEG_TIMEOUT_SECS + 5);
      let _ = tokio::time::timeout(wait, handle).await;
    }
    Some((pipeline_epoch, my_epoch, cancel))
  } else {
    // cache_hit：读 is_finished 与写 epoch/token 同一把锁，避免中间窗口
    let mut guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
    let should_restart = match &guard.pipeline {
      None => true,
      Some(h) => h.is_finished(),
    };
    if should_restart {
      let my_epoch = guard.pipeline_epoch.fetch_add(1, Ordering::SeqCst) + 1;
      let token = ScanCancelToken::default();
      guard.cancel = token.clone();
      Some((Arc::clone(&guard.pipeline_epoch), my_epoch, token))
    } else {
      None
    }
  };

  let groups = if need_full_discover {
    let app_discover = app.clone();
    let root_discover = root.clone();
    let album_dir_clone = album_data_dir.clone();
    match tokio::task::spawn_blocking(move || {
      scanner::discover_groups(&app_discover, &root_discover, &album_dir_clone)
    })
    .await
    .map_err(|e| format!("扫描任务失败: {e}"))
    .and_then(|r| r)
    {
      Ok(groups) => groups,
      Err(e) => {
        // 失败回滚 dirty，避免下次误走 cache_hit 读旧库
        dirty_flag.store(true, Ordering::SeqCst);
        log::error!("album.scan: discover failed: {e}");
        return Err(e);
      }
    }
  } else {
    let root_for_cache = root.clone();
    let album_dir_for_cache = album_data_dir.clone();
    tokio::task::spawn_blocking(move || {
      let conn = db::open_db(&album_dir_for_cache)?;
      db::load_groups(&conn, &root_for_cache)
    })
    .await
    .map_err(|e| format!("缓存查询任务失败: {e}"))??
  };

  {
    let mut guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
    guard.watcher = start_watching(root.clone(), Arc::clone(&guard.dirty));
    guard.last_root = root.clone();
  }

  if let Some((pipeline_epoch, my_epoch, cancel)) = pipeline_slot {
    let app_bg = app.clone();
    let root_for_bg = root.clone();
    let album_dir_for_bg = album_data_dir.clone();
    let groups_bg = groups.clone();
    let thumb_pending = {
      let guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
      Arc::clone(&guard.thumb_pending)
    };
    let handle = tokio::task::spawn_blocking(move || {
      scanner::run_thumbnail_pipeline(
        app_bg,
        root_for_bg,
        album_dir_for_bg,
        ffmpeg_bin,
        groups_bg,
        cancel,
        pipeline_epoch,
        my_epoch,
        thumb_pending,
      );
    });
    if let Ok(mut guard) = state.lock() {
      guard.pipeline = Some(handle);
    }
  } else {
    // 旧管线仍在跑：把本次列表缺图 path 追加进 pending，由现有 worker drain
    // （同步入库不再写 pending，刷新时若管线未结束须补挂，否则新图会一直无缩略图）
    let thumb_pending = {
      let guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
      Arc::clone(&guard.thumb_pending)
    };
    let mut seed: Vec<String> = Vec::new();
    for group in &groups {
      for file in &group.files {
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

  let file_count: usize = groups.iter().map(|g| g.files.len()).sum();
  log::info!(
    "album.scan: listed groups={} files={file_count} full_discover={need_full_discover}",
    groups.len()
  );
  Ok(groups)
}

fn persist_playback_path(album_data_dir: &std::path::Path, source_path: &str, cache_path: &str) {
  if let Ok(conn) = db::open_db(album_data_dir) {
    let _ = db::update_playback_path(&conn, source_path, cache_path);
  }
}

/// 打开视频时一次 ffmpeg 探测取 codec+分辨率+时长；分辨率与时长落库（仅 path 行存在时生效）
/// @note 时长只在读到时写入；Live 的 mov 不是 media 行主键，UPDATE 自然无命中
fn probe_and_persist_video_stream(
  album_data_dir: &std::path::Path,
  source_path: &str,
  probe: Option<&std::path::Path>,
) -> (Option<u32>, Option<u32>, Option<String>) {
  let Some(probe) = probe else {
    return (None, None, None);
  };
  let Some(info) =
    ffmpeg::probe_video_stream_info(probe, std::path::Path::new(source_path))
  else {
    return (None, None, None);
  };
  let dims = match (info.width, info.height) {
    (Some(w), Some(h)) => Some((w, h)),
    _ => None,
  };
  if dims.is_some() || info.duration_ms.is_some() {
    if let Ok(conn) = db::open_db(album_data_dir) {
      if let Some((w, h)) = dims {
        let _ = db::update_dimensions(&conn, source_path, w, h);
      }
      if let Some(ms) = info.duration_ms {
        let _ = db::update_duration_batch(&conn, &[(source_path.to_string(), ms)]);
      }
    }
  }
  let (width, height) = dims.map_or((None, None), |(w, h)| (Some(w), Some(h)));
  (width, height, info.codec)
}

/// 删除本地媒体文件及 media.db 索引（不触碰 iCloud sync assets）
/// @param paths 主文件绝对路径；Live Photo 会一并处理 video_path 与播放代理
/// @note 原文件（主路径 + Live mov）→ 回收站；thumb/preview/playback 缓存 → 永久删除
#[tauri::command]
pub async fn album_delete_local(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
  paths: Vec<String>,
) -> Result<u32, String> {
  if paths.is_empty() {
    return Ok(0);
  }
  let deleted = tokio::task::spawn_blocking(move || {
    let album_data_dir = album_dir(&app)?;
    // 允许范围：相册根目录（同步落盘目录 {albumRoot}/iCloudSync 在其下）
    let album_root = settings::load_settings(&app)?.root_dir.trim().to_string();
    if album_root.is_empty() {
      return Err("尚未设置相册目录，无法删除本地文件".into());
    }
    let allowed_roots = vec![std::path::PathBuf::from(&album_root)];
    let app_data = cache_dirs::app_data_from_album_dir(&album_data_dir);
    let cache_roots = vec![
      cache_dirs::thumbs_dir(app_data),
      cache_dirs::preview_cache_dir(app_data),
    ];
    let mut deleted = 0u32;
    let conn = db::open_db(&album_data_dir)?;

    // 先整体校验，任一路径越界则一个都不删
    for path in paths.iter().map(|p| p.trim()).filter(|p| !p.is_empty()) {
      if !is_within_any_root(std::path::Path::new(path), &allowed_roots) {
        log::warn!("album: 拒绝删除相册目录之外的路径: {path}");
        return Err(format!("只能删除相册目录内的文件: {path}"));
      }
    }

    for path in paths {
      let path = path.trim();
      if path.is_empty() {
        continue;
      }
      let (thumb, preview, video, playback) = db::get_media_companion_paths(&conn, path)?;

      // 原媒体：主文件 + Live 配对 mov → 回收站
      let mut originals: Vec<std::path::PathBuf> = vec![std::path::PathBuf::from(path)];
      let video_path = video.filter(|s| !s.is_empty() && s != path);
      if let Some(ref v) = video_path {
        // 索引里的配对 mov 若不在相册目录内，不移入回收站
        if is_within_any_root(std::path::Path::new(v), &allowed_roots) {
          originals.push(std::path::PathBuf::from(v));
        } else {
          log::warn!("album: 跳过相册目录之外的实况配对文件: {v}");
        }
      }

      let caches = collect_derived_cache_paths(
        &album_data_dir,
        path,
        thumb.as_deref(),
        preview.as_deref(),
        video_path.as_deref(),
        playback.as_deref(),
      );

      for p in &originals {
        trash_original_file(p)?;
      }
      // 派生缓存只允许永久删除缩略图/预览缓存目录里的文件，避免索引里的异常路径误删原件
      let caches: Vec<std::path::PathBuf> = caches
        .into_iter()
        .filter(|c| {
          let ok = is_within_any_root(c, &cache_roots);
          if !ok {
            log::warn!("album: 跳过缓存目录之外的派生路径: {}", c.display());
          }
          ok
        })
        .collect();
      purge_derived_cache_paths(&caches);

      if db::delete_media_by_path(&conn, path)? {
        deleted += 1;
      }
    }
    Ok::<u32, String>(deleted)
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))??;

  if deleted > 0 {
    if let Ok(guard) = state.lock() {
      guard.dirty.store(true, Ordering::SeqCst);
    }
  }
  log::info!("album.scan: deleted local count={deleted}");
  Ok(deleted)
}

/// 批量修改拍摄时间：可覆盖已有值；同步风格文件名改前缀；可选写 JPEG EXIF
#[tauri::command]
pub async fn album_set_capture_at(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
  request: types::AlbumSetCaptureAtRequest,
) -> Result<types::AlbumSetCaptureAtResult, String> {
  let write_exif = request.write_exif;
  let items: Vec<(String, String)> = request
    .items
    .into_iter()
    .map(|it| (it.path, it.capture_at))
    .collect();

  let result = tokio::task::spawn_blocking(move || {
    let album_data_dir = album_dir(&app)?;
    let conn = db::open_db(&album_data_dir)?;
    let (updated, rejected, written, renames) = db::set_capture_at_user_batch(&conn, &items)?;

    // 同步 state.db 的 dest_path 随本地改名（避免已下载角标误判丢失）
    if !renames.is_empty() {
      remap_sync_dest_paths(&app, &renames);
    }

    let mut exif_written = 0u32;
    let mut exif_failed = 0u32;
    if write_exif {
      for (path, secs) in &written {
        match exif_write::write_capture_at_exif(std::path::Path::new(path), *secs) {
          Ok(()) => exif_written += 1,
          Err(e) => {
            log::warn!("album: write exif {path}: {e}");
            exif_failed += 1;
          }
        }
      }
    }

    let renames = renames
      .into_iter()
      .map(|(from, to)| types::AlbumPathRename { from, to })
      .collect();

    Ok::<types::AlbumSetCaptureAtResult, String>(types::AlbumSetCaptureAtResult {
      updated,
      rejected,
      exif_written,
      exif_failed,
      renames,
    })
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))??;

  if result.updated > 0 {
    if let Ok(guard) = state.lock() {
      guard.dirty.store(true, Ordering::SeqCst);
    }
  }
  Ok(result)
}

/// best-effort：按旧绝对路径改写 iCloud / QQ 空间 sync `assets.dest_path`
fn remap_sync_dest_paths(app: &AppHandle, renames: &[(String, String)]) {
  crate::icloud_sync::remap_dest_paths(app, renames);
  crate::qzone_legacy::remap_dest_paths(app, renames);
}

/// 扫描相册根全量媒体重复组（组内落库优先正本；不含删盘）
#[tauri::command]
pub async fn album_find_local_duplicates(app: AppHandle) -> Result<Vec<DuplicateGroup>, String> {
  tokio::task::spawn_blocking(move || duplicates::find_local_duplicates(&app))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

/// 重复清理弹窗：可见行 lazy 拉取缩略图（HEIC/视频等）
#[tauri::command]
pub async fn album_resolve_duplicate_thumb(
  app: AppHandle,
  path: String,
) -> Result<Option<String>, String> {
  tokio::task::spawn_blocking(move || Ok(duplicates::resolve_display_thumb_on_demand(&app, &path)))
    .await
    .map_err(|e| format!("任务失败: {e}"))?
}

/// 打开灯箱时准备可播放路径：H.264 等原生格式原样返回；HEVC/MOV 转 H.264 MP4 缓存
/// 同时 ffmpeg 探测编码分辨率并写入 media.db（单独视频信息面板用）
#[tauri::command]
pub async fn album_ensure_playback(
  app: AppHandle,
  path: String,
) -> Result<types::AlbumPlaybackResult, String> {
  tauri::async_runtime::spawn_blocking(move || prepare_playback(app, path))
    .await
    .map_err(|e| format!("播放准备任务失败: {e}"))?
}

fn prepare_playback(
  app: AppHandle,
  path: String,
) -> Result<types::AlbumPlaybackResult, String> {
  use std::path::PathBuf;
  use std::time::UNIX_EPOCH;

  let path = path.trim().to_string();
  if path.is_empty() {
    return Err("路径为空".into());
  }
  let src = PathBuf::from(&path);
  if !src.is_file() {
    return Err(format!("文件不存在: {path}"));
  }

  let ext = src
    .extension()
    .and_then(|e| e.to_str())
    .unwrap_or("")
    .to_lowercase();
  if !thumbnail::is_video_ext(&ext) {
    return Ok(types::AlbumPlaybackResult {
      path,
      width: None,
      height: None,
    });
  }

  let modified = std::fs::metadata(&src)
    .and_then(|m| m.modified())
    .ok()
    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
    .map(|d| d.as_secs() as i64)
    .unwrap_or(0);

  let album_data_dir = album_dir(&app)?;
  let cache_dir = cache_dirs::preview_cache_dir(cache_dirs::app_data_from_album_dir(&album_data_dir));
  std::fs::create_dir_all(&cache_dir).map_err(|e| format!("创建播放缓存目录失败: {e}"))?;

  let cache_file = thumbnail::playback_cache_file(&cache_dir, &path, modified);
  if let Ok(conn) = db::open_db(&album_data_dir) {
    if let Ok((_, _, _, Some(saved))) = db::get_media_companion_paths(&conn, &path) {
      let saved = saved.trim().to_string();
      let saved_path = PathBuf::from(&saved);
      let saved_ok = saved_path.is_file()
        && std::fs::metadata(&saved_path).map(|m| m.len() > 0).unwrap_or(false);
      // 源路径入库表示已确认可直接播放；代理路径则命中磁盘缓存。都不再探测
      if saved_ok && (saved == path || saved_path == cache_file) {
        return Ok(types::AlbumPlaybackResult {
          path: saved,
          width: None,
          height: None,
        });
      }
    }
  }

  let probe_bin = ffmpeg::resolve_ffmpeg_binary(&app);
  log::info!("album: 播放缓存未命中，准备兜底 ({path})");
  let (width, height, codec) =
    probe_and_persist_video_stream(&album_data_dir, &path, probe_bin.as_deref());

  if cache_file.is_file()
    && std::fs::metadata(&cache_file)
      .map(|m| m.len() > 0)
      .unwrap_or(false)
  {
    let cache_ok = probe_bin
      .as_ref()
      .map(|p| ffmpeg::is_web_playable_h264(p, &cache_file))
      .unwrap_or(true);
    if cache_ok {
      let cache_path = cache_file.to_string_lossy().into_owned();
      persist_playback_path(&album_data_dir, &path, &cache_path);
      return Ok(types::AlbumPlaybackResult {
        path: cache_path,
        width,
        height,
      });
    }
    let _ = std::fs::remove_file(&cache_file);
    log::warn!("album: 播放代理缓存无效，将重新转码: {}", cache_file.display());
  }

  let needs_transcode = if ffmpeg::prefer_playback_proxy(&ext) {
    true
  } else if let Some(ref c) = codec {
    ffmpeg::needs_playback_transcode(c)
  } else {
    false
  };

  if !needs_transcode {
    persist_playback_path(&album_data_dir, &path, &path);
    return Ok(types::AlbumPlaybackResult {
      path,
      width,
      height,
    });
  }

  let ffmpeg_bin = ffmpeg::resolve_ffmpeg_binary(&app).ok_or_else(|| {
    "未找到 ffmpeg，无法转码 HEVC 视频。开发环境请运行: pnpm run cs:ffmpeg-fetch".to_string()
  })?;

  let partial = cache_file.with_extension("mp4.partial");
  let path_for_err = path.clone();
  let ok = if !ffmpeg::transcode_for_web_playback(&ffmpeg_bin, &src, &partial) {
    let _ = std::fs::remove_file(&partial);
    false
  } else if cache_file.is_file()
    && std::fs::metadata(&cache_file).map(|m| m.len() > 0).unwrap_or(false)
  {
    let _ = std::fs::remove_file(&partial);
    true
  } else if std::fs::metadata(&partial).map(|m| m.len() > 0).unwrap_or(false) {
    if cache_file.is_file() {
      let _ = std::fs::remove_file(&cache_file);
    }
    std::fs::rename(&partial, &cache_file).is_ok()
  } else {
    false
  };

  if !ok {
    if let Ok(conn) = db::open_db(&album_data_dir) {
      let _ = db::mark_thumb_failed(&conn, &path_for_err);
    }
    return Err(format!("HEVC 转码失败: {path_for_err}"));
  }
  if let Some(ref probe) = probe_bin {
    if !ffmpeg::is_web_playable_h264(probe, &cache_file) {
      let _ = std::fs::remove_file(&cache_file);
      return Err(format!("转码结果无法播放: {path_for_err}"));
    }
  }
  let cache_path = cache_file.to_string_lossy().into_owned();
  persist_playback_path(&album_data_dir, &path, &cache_path);
  Ok(types::AlbumPlaybackResult {
    path: cache_path,
    width,
    height,
  })
}

/// 打开灯箱时把邻项推进播放准备队列，后台转码或记下可播结论
/// @note 当前项由 `album_ensure_playback` 负责；邻项只提前做，失败不影响当前播放
#[tauri::command]
pub async fn album_nudge_playback(app: AppHandle, paths: Vec<String>) -> Result<(), String> {
  ffmpeg::push_playback_nudge(&paths);
  tauri::async_runtime::spawn_blocking(move || {
    while let Some(path) = ffmpeg::pop_playback_nudge() {
      let _ = prepare_playback(app.clone(), path);
    }
  });
  Ok(())
}

/// 将树节点相对路径解析为相册根下的绝对目录；拒绝 `..` 与越界
fn resolve_album_subdir(root: &std::path::Path, rel: &str) -> Result<std::path::PathBuf, String> {
  let normalized = rel.trim().replace('\\', "/");
  let joined = if normalized.is_empty() || normalized == "." {
    root.to_path_buf()
  } else {
    let mut path = root.to_path_buf();
    for seg in normalized.split('/').filter(|s| !s.is_empty()) {
      if seg == ".." || seg == "." {
        return Err("非法相对路径".to_string());
      }
      path.push(seg);
    }
    path
  };

  let root_canon = root
    .canonicalize()
    .map_err(|e| format!("相册根目录无效: {e}"))?;
  let target_canon = joined
    .canonicalize()
    .map_err(|e| format!("目录不存在或无法访问: {e}"))?;
  if !target_canon.starts_with(&root_canon) {
    return Err("路径超出相册根目录".to_string());
  }
  if !target_canon.is_dir() {
    return Err("目标不是目录".to_string());
  }
  Ok(target_canon)
}

/**
 * 在系统资源管理器中打开相册子目录
 * @param rel_path 与前端树节点 key 一致（`.` 为根）
 * @note 走 Rust opener，避免前端 openPath 的 capability 路径 scope（相册根用户自选）
 */
#[tauri::command]
pub async fn album_open_dir(app: AppHandle, rel_path: String) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;

  let target = {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
      let settings = settings::load_settings(&app)?;
      let root = settings.root_dir.trim();
      if root.is_empty() {
        return Err("相册根目录未设置".to_string());
      }
      resolve_album_subdir(std::path::Path::new(root), &rel_path)
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))?
  }?;

  app
    .opener()
    .open_path(target.to_string_lossy().as_ref(), None::<&str>)
    .map_err(|e| {
      log::error!("album.scan: open dir failed: {e}");
      format!("打开目录失败: {e}")
    })
}

/// 将绝对文件路径校验为相册根下的规范路径；拒绝越界与目录
fn resolve_album_file(root: &std::path::Path, file_path: &str) -> Result<std::path::PathBuf, String> {
  let raw = file_path.trim();
  if raw.is_empty() {
    return Err("文件路径为空".to_string());
  }
  let root_canon = root
    .canonicalize()
    .map_err(|e| format!("相册根目录无效: {e}"))?;
  let target_canon = std::path::Path::new(raw)
    .canonicalize()
    .map_err(|e| format!("文件不存在或无法访问: {e}"))?;
  if !target_canon.starts_with(&root_canon) {
    return Err("路径超出相册根目录".to_string());
  }
  if !target_canon.is_file() {
    return Err("目标不是文件".to_string());
  }
  Ok(target_canon)
}

/**
 * 在系统资源管理器中定位并选中文件
 * @note 走 opener.reveal_item_in_dir；路径须在相册根下
 */
#[tauri::command]
pub async fn album_reveal_in_explorer(app: AppHandle, path: String) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;

  let target = {
    let app = app.clone();
    tokio::task::spawn_blocking(move || {
      let settings = settings::load_settings(&app)?;
      let root = settings.root_dir.trim();
      if root.is_empty() {
        return Err("相册根目录未设置".to_string());
      }
      resolve_album_file(std::path::Path::new(root), &path)
    })
    .await
    .map_err(|e| format!("任务失败: {e}"))?
  }?;

  app
    .opener()
    .reveal_item_in_dir(&target)
    .map_err(|e| format!("在资源管理器中显示失败: {e}"))
}

/// 预览缓存占用：HEIC 全尺寸图、播放代理、iCloud 云预览；不含宫格缩略图
#[tauri::command]
pub async fn album_preview_cache_stats(app: AppHandle) -> Result<PreviewCacheStats, String> {
  tokio::task::spawn_blocking(move || {
    let album_data_dir = album_dir(&app)?;
    Ok(PreviewCacheStats {
      bytes: fs_delete::preview_cache_bytes(&album_data_dir),
    })
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}

/// 清理预览缓存目录；保留缩略图与相册原件
/// @note 扫描管线进行中拒绝清理，避免删掉正在写入的预览文件
#[tauri::command]
pub async fn album_clear_preview_cache(
  app: AppHandle,
  state: State<'_, Mutex<AlbumState>>,
) -> Result<PreviewCacheStats, String> {
  {
    let guard = state.lock().map_err(|e| format!("锁失败: {e}"))?;
    if guard
      .pipeline
      .as_ref()
      .is_some_and(|handle| !handle.is_finished())
    {
      return Err("正在准备预览，请稍后再清理".to_string());
    }
  }

  tokio::task::spawn_blocking(move || {
    let album_data_dir = album_dir(&app)?;
    let removed = fs_delete::clear_preview_cache_files(&album_data_dir)?;
    let conn = db::open_db(&album_data_dir)?;
    db::clear_preview_playback_paths(&conn)?;
    log::info!("album: preview cache cleared bytes={removed}");
    Ok(PreviewCacheStats {
      bytes: fs_delete::preview_cache_bytes(&album_data_dir),
    })
  })
  .await
  .map_err(|e| format!("任务失败: {e}"))?
}
