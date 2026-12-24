//! iCloud 媒体自定义协议 `icloudimg`
//! 职责：WebView 按 asset_id 拉 thumb 或灯箱原图（本地 dest 优先 → sidecar 兜底）
//! 适用：`http://icloudimg.localhost/?id=<urlencoded asset_id>&k=thumb|original`
//!
//! 为何优先本地：已同步 dest_path 在盘上，不占 sidecar 单飞锁
//! 为何限流：未同步走 sidecar，单飞无门闸会全部挂起
//! 列表不再请求 thumb；`k=original` 仅灯箱当前项按需拉取

use std::fs;
use std::io::Cursor;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::Duration;

use serde_json::json;
use tauri::http::{header, Request, StatusCode};
use tauri::{AppHandle, Manager, UriSchemeContext, UriSchemeResponder, Wry};

use crate::album::{cache_dirs, db as album_db, ffmpeg, heic_decode, settings as album_settings, thumbnail};
use crate::sync_common::FetchGate;

use super::db::{get_asset_dest_path, get_asset_preview_source, open_db, state_db_path};
use super::queue::SidecarClientHandle;
use super::settings::load_settings;
use super::sidecar::session_dir;

/// 同时向 sidecar 发起预览上限（sidecar 本身单飞，>2 只会堆线程）
const MAX_INFLIGHT: u32 = 2;
/// thumb 体积上限（与 sidecar PREVIEW_PROBE_MAX_BYTES.thumb 对齐）
const THUMB_MAX: u64 = 2 * 1024 * 1024;
/// 灯箱图片原图体积上限（HEIC 转 JPEG 后）
const ORIGINAL_MAX: u64 = 80 * 1024 * 1024;
/// 云端 ORIGINAL 落盘上限：视频原片常大于灯箱可回传体积，先落盘再转码
const ORIGINAL_DOWNLOAD_MAX: u64 = 512 * 1024 * 1024;
/// 灯箱视频回传上限（转码后的 H.264）
const VIDEO_ORIGINAL_MAX: u64 = 128 * 1024 * 1024;

fn fetch_gate() -> &'static FetchGate {
  static GATE: OnceLock<FetchGate> = OnceLock::new();
  GATE.get_or_init(|| FetchGate::new(MAX_INFLIGHT))
}

fn acquire_fetch_slot() {
  fetch_gate().acquire();
}

fn release_fetch_slot() {
  fetch_gate().release();
}

/**
 * 异步协议入口（由 lib.rs 注册为 `icloudimg`）
 * 后台线程拉 thumb / 灯箱原图，不堵 WebView 主线程
 */
pub fn handle_request(
  ctx: UriSchemeContext<'_, Wry>,
  request: Request<Vec<u8>>,
  responder: UriSchemeResponder,
) {
  let app = ctx.app_handle().clone();
  std::thread::spawn(move || {
    let response = match serve_media(&app, request.uri()) {
      // 自定义协议不走 app.security.headers；带 CORP 以便 require-corp 场景也能嵌（S3 下无害）
      Ok((ctype, bytes)) => tauri::http::Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, ctype)
        .header(header::CACHE_CONTROL, "private, max-age=604800")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header("Cross-Origin-Resource-Policy", "cross-origin")
        .body(bytes)
        .unwrap_or_else(|_| empty_response(StatusCode::INTERNAL_SERVER_ERROR)),
      Err(code) => empty_response(code),
    };
    responder.respond(response);
  });
}

fn empty_response(status: StatusCode) -> tauri::http::Response<Vec<u8>> {
  tauri::http::Response::builder()
    .status(status)
    .header(header::CONTENT_TYPE, "text/plain")
    .body(Vec::new())
    .unwrap_or_else(|_| tauri::http::Response::new(Vec::new()))
}

fn serve_media(app: &AppHandle, uri: &tauri::http::Uri) -> Result<(String, Vec<u8>), StatusCode> {
  let (asset_id, kind) = extract_params(uri).ok_or(StatusCode::BAD_REQUEST)?;
  if kind == "original" {
    return serve_original(app, &asset_id);
  }
  // 仅 thumb / original；其它 size 拒绝
  if kind != "thumb" {
    return Err(StatusCode::BAD_REQUEST);
  }
  serve_thumb(app, &asset_id)
}

fn serve_thumb(app: &AppHandle, asset_id: &str) -> Result<(String, Vec<u8>), StatusCode> {
  let asset_id = asset_id.to_string();

  if let Some(hit) = read_cache(app, &asset_id) {
    return Ok(hit);
  }

  // 已同步图片：本地有原图，直接 image crate 缩图，<50ms，不占 sidecar 单飞锁
  if let Some(hit) = serve_local_thumb(app, &asset_id)? {
    return Ok(hit);
  }

  // 未同步 / 本地不支持格式（HEIC 等）：走 sidecar preview_probe
  let settings = load_settings(app).map_err(|_| StatusCode::UNAUTHORIZED)?;
  let apple_id = settings.apple_id.trim().to_string();
  if apple_id.is_empty() {
    return Err(StatusCode::UNAUTHORIZED);
  }
  let session_path = session_dir(app).map_err(|_| StatusCode::UNAUTHORIZED)?;

  let dest = cache_bin_path(app, &asset_id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  if let Some(parent) = dest.parent() {
    fs::create_dir_all(parent).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  }

  let handle = app
    .state::<SidecarClientHandle>()
    .client();

  acquire_fetch_slot();
  // 缩略图不必等满 120s；超时尽快失败，避免 WebView 长时间 LOADING 卡死感
  let event = handle.request_with_timeout(
    app,
    json!({
      "cmd": "preview_probe",
      "apple_id": apple_id,
      "session_dir": session_path.to_string_lossy(),
      "asset_id": asset_id,
      "size": "thumb",
      "dest_path": dest.to_string_lossy(),
    }),
    Duration::from_secs(45),
  );
  release_fetch_slot();

  let event = event.map_err(|_| StatusCode::BAD_GATEWAY)?;
  if event.event_type != "done" {
    let code = event.code.unwrap_or_default();
    if code == "preview_size_missing" || code == "auth_failed" || code == "session_expired" {
      return Err(StatusCode::NOT_FOUND);
    }
    return Err(StatusCode::BAD_GATEWAY);
  }

  let meta = fs::metadata(&dest).map_err(|_| StatusCode::BAD_GATEWAY)?;
  if meta.len() == 0 || meta.len() > THUMB_MAX {
    let _ = fs::remove_file(&dest);
    return Err(StatusCode::PAYLOAD_TOO_LARGE);
  }

  let bytes = fs::read(&dest).map_err(|_| StatusCode::BAD_GATEWAY)?;
  let ctype = event
    .extra
    .get("content_type")
    .and_then(|v| v.as_str())
    .map(str::trim)
    .filter(|s| !s.is_empty())
    .unwrap_or("image/jpeg")
    .to_string();
  // 探针可能返回 application/octet-stream；按魔数纠正，便于 WebView 解码
  let ctype = sniff_image_ctype(&bytes).unwrap_or(ctype);
  write_ctype_meta(app, &asset_id, &ctype);
  Ok((ctype, bytes))
}

/// 灯箱原图：本地 dest 优先，否则 sidecar 拉 ORIGINAL；HEIC 转 JPEG，MOV/HEVC 转 H.264
fn serve_original(app: &AppHandle, asset_id: &str) -> Result<(String, Vec<u8>), StatusCode> {
  if let Some(hit) = read_original_cache(app, asset_id) {
    return Ok(hit);
  }

  let source = lookup_preview_source(app, asset_id)?;
  if let Some(dest) = source
    .as_ref()
    .and_then(|s| s.dest_path.as_ref())
    .filter(|p| Path::new(p).is_file())
  {
    return prepare_original_display(
      app,
      Path::new(dest),
      source.as_ref().map(|s| s.media_kind.as_str()).unwrap_or(""),
      source
        .as_ref()
        .map(|s| s.original_filename.as_str())
        .unwrap_or(""),
      asset_id,
    );
  }

  let fetched = fetch_cloud_original(app, asset_id)?;
  prepare_original_display(
    app,
    &fetched,
    source.as_ref().map(|s| s.media_kind.as_str()).unwrap_or(""),
    source
      .as_ref()
      .map(|s| s.original_filename.as_str())
      .unwrap_or(""),
    asset_id,
  )
}

fn lookup_preview_source(
  app: &AppHandle,
  asset_id: &str,
) -> Result<Option<super::db::AssetPreviewSource>, StatusCode> {
  let settings = load_settings(app).map_err(|_| StatusCode::UNAUTHORIZED)?;
  let apple_id = settings.apple_id.trim();
  if apple_id.is_empty() {
    return Err(StatusCode::UNAUTHORIZED);
  }
  let db_path = state_db_path(app).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  let conn = open_db(&db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  get_asset_preview_source(&conn, apple_id, asset_id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)
}

fn fetch_cloud_original(app: &AppHandle, asset_id: &str) -> Result<PathBuf, StatusCode> {
  let settings = load_settings(app).map_err(|_| StatusCode::UNAUTHORIZED)?;
  let apple_id = settings.apple_id.trim().to_string();
  if apple_id.is_empty() {
    return Err(StatusCode::UNAUTHORIZED);
  }
  let session_path = session_dir(app).map_err(|_| StatusCode::UNAUTHORIZED)?;
  let dest = original_src_path(app, asset_id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  if dest.is_file()
    && fs::metadata(&dest)
      .map(|m| m.len() > 0 && m.len() <= ORIGINAL_DOWNLOAD_MAX)
      .unwrap_or(false)
  {
    return Ok(dest);
  }
  if let Some(parent) = dest.parent() {
    fs::create_dir_all(parent).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  }

  let handle = app.state::<SidecarClientHandle>().client();
  acquire_fetch_slot();
  // 原图/原片比 thumb 大，超时放宽；仍在后台线程，不堵 UI
  let event = handle.request_with_timeout(
    app,
    json!({
      "cmd": "preview_probe",
      "apple_id": apple_id,
      "session_dir": session_path.to_string_lossy(),
      "asset_id": asset_id,
      "size": "original",
      "dest_path": dest.to_string_lossy(),
    }),
    Duration::from_secs(180),
  );
  release_fetch_slot();

  let event = event.map_err(|_| StatusCode::BAD_GATEWAY)?;
  if event.event_type != "done" {
    let code = event.code.unwrap_or_default();
    if code == "preview_size_missing" || code == "auth_failed" || code == "session_expired" {
      return Err(StatusCode::NOT_FOUND);
    }
    if code == "preview_too_large" {
      return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    return Err(StatusCode::BAD_GATEWAY);
  }
  let meta = fs::metadata(&dest).map_err(|_| StatusCode::BAD_GATEWAY)?;
  if meta.len() == 0 || meta.len() > ORIGINAL_DOWNLOAD_MAX {
    let _ = fs::remove_file(&dest);
    return Err(StatusCode::PAYLOAD_TOO_LARGE);
  }
  Ok(dest)
}

fn prepare_original_display(
  app: &AppHandle,
  path: &Path,
  media_kind: &str,
  original_filename: &str,
  asset_id: &str,
) -> Result<(String, Vec<u8>), StatusCode> {
  let ext = file_ext(path).or_else(|| file_ext(Path::new(original_filename)));
  let looks_video = media_kind == "video"
    || ext.as_deref().is_some_and(thumbnail::is_video_ext)
    || sniff_video_file(path);
  if looks_video {
    return serve_video_original(app, path, asset_id);
  }
  if ext.as_deref().is_some_and(thumbnail::is_heif_ext) || sniff_heif_file(path) {
    return serve_heif_as_jpeg(app, path, asset_id);
  }

  let bytes = read_capped(path, ORIGINAL_MAX)?;
  if let Some(ctype) = sniff_image_ctype(&bytes) {
    return Ok((ctype, bytes));
  }
  // TIFF/BMP 等 WebView 不能直接显示，转 JPEG
  if let Ok(img) = image::open(path) {
    let jpeg = encode_jpeg(img)?;
    write_original_cache(app, asset_id, "image/jpeg", &jpeg);
    return Ok(("image/jpeg".into(), jpeg));
  }
  serve_heif_as_jpeg(app, path, asset_id)
}

fn serve_heif_as_jpeg(
  app: &AppHandle,
  path: &Path,
  asset_id: &str,
) -> Result<(String, Vec<u8>), StatusCode> {
  let ffmpeg_bin = ffmpeg::resolve_ffmpeg_binary(app);
  let img = heic_decode::decode_heif_file(path, ffmpeg_bin.as_deref()).ok_or(StatusCode::BAD_GATEWAY)?;
  let jpeg = encode_jpeg(img)?;
  if jpeg.is_empty() || jpeg.len() as u64 > ORIGINAL_MAX {
    return Err(StatusCode::PAYLOAD_TOO_LARGE);
  }
  write_original_cache(app, asset_id, "image/jpeg", &jpeg);
  Ok(("image/jpeg".into(), jpeg))
}

fn serve_video_original(
  app: &AppHandle,
  path: &Path,
  asset_id: &str,
) -> Result<(String, Vec<u8>), StatusCode> {
  let play_path = ensure_web_playable_video(app, path, asset_id)?;
  let bytes = read_capped(&play_path, VIDEO_ORIGINAL_MAX)?;
  let ctype = if play_path
    .extension()
    .and_then(|e| e.to_str())
    .is_some_and(|e| e.eq_ignore_ascii_case("mp4"))
  {
    "video/mp4".into()
  } else {
    sniff_video_ctype(&bytes).unwrap_or_else(|| "video/mp4".into())
  };
  // 转码产物才写入协议缓存；本地 dest 已在盘上，避免再复制一份原片
  if play_path != path {
    write_original_cache(app, asset_id, &ctype, &bytes);
  }
  Ok((ctype, bytes))
}

/// 已同步视频优先走相册播放代理；未同步 MOV/HEVC 在媒体缓存里转 H.264
fn ensure_web_playable_video(
  app: &AppHandle,
  src: &Path,
  asset_id: &str,
) -> Result<PathBuf, StatusCode> {
  if let Ok(album_data_dir) = album_settings::album_dir(app) {
    if let Ok(album_conn) = album_db::open_db(&album_data_dir) {
      if let Ok((_, _, _, Some(saved))) =
        album_db::get_media_companion_paths(&album_conn, &src.to_string_lossy())
      {
        let saved = saved.trim();
        if !saved.is_empty() && Path::new(saved).is_file() {
          return Ok(PathBuf::from(saved));
        }
      }
    }
  }

  let ext = file_ext(src).unwrap_or_default();
  let probe = ffmpeg::resolve_ffmpeg_binary(app);
  let codec = probe
    .as_ref()
    .and_then(|p| ffmpeg::probe_video_codec(p, src));
  let needs_transcode = ffmpeg::prefer_playback_proxy(&ext)
    || codec
      .as_deref()
      .is_some_and(ffmpeg::needs_playback_transcode)
    || (ext.is_empty() && codec.as_deref() != Some("h264"));
  if !needs_transcode {
    return Ok(src.to_path_buf());
  }

  let cache = original_play_path(app, asset_id).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  if cache.is_file()
    && fs::metadata(&cache)
      .map(|m| m.len() > 0)
      .unwrap_or(false)
  {
    return Ok(cache);
  }
  let ffmpeg_bin = ffmpeg::resolve_ffmpeg_binary(app).ok_or(StatusCode::BAD_GATEWAY)?;
  let partial = cache.with_extension("mp4.partial");
  if !ffmpeg::transcode_for_web_playback(&ffmpeg_bin, src, &partial) {
    let _ = fs::remove_file(&partial);
    return Err(StatusCode::BAD_GATEWAY);
  }
  if cache.is_file() {
    let _ = fs::remove_file(&cache);
  }
  fs::rename(&partial, &cache).map_err(|_| StatusCode::BAD_GATEWAY)?;
  Ok(cache)
}

fn encode_jpeg(img: image::DynamicImage) -> Result<Vec<u8>, StatusCode> {
  let rgb = image::DynamicImage::ImageRgb8(img.to_rgb8());
  let mut buf = Vec::new();
  rgb
    .write_to(&mut Cursor::new(&mut buf), image::ImageFormat::Jpeg)
    .map_err(|_| StatusCode::BAD_GATEWAY)?;
  Ok(buf)
}

fn read_capped(path: &Path, max: u64) -> Result<Vec<u8>, StatusCode> {
  let meta = fs::metadata(path).map_err(|_| StatusCode::BAD_GATEWAY)?;
  if meta.len() == 0 || meta.len() > max {
    return Err(StatusCode::PAYLOAD_TOO_LARGE);
  }
  fs::read(path).map_err(|_| StatusCode::BAD_GATEWAY)
}

fn file_ext(path: &Path) -> Option<String> {
  path
    .extension()
    .and_then(|e| e.to_str())
    .map(|e| e.to_lowercase())
    .filter(|e| !e.is_empty())
}

fn read_head(path: &Path, n: usize) -> Option<Vec<u8>> {
  let mut buf = vec![0u8; n];
  let mut f = fs::File::open(path).ok()?;
  use std::io::Read;
  let read = f.read(&mut buf).ok()?;
  buf.truncate(read);
  Some(buf)
}

fn sniff_heif_file(path: &Path) -> bool {
  let Some(head) = read_head(path, 12) else {
    return false;
  };
  is_heif_bytes(&head)
}

fn sniff_video_file(path: &Path) -> bool {
  let Some(head) = read_head(path, 12) else {
    return false;
  };
  is_video_bytes(&head)
}

fn is_heif_bytes(bytes: &[u8]) -> bool {
  if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
    return false;
  }
  matches!(
    &bytes[8..12],
    b"heic" | b"heix" | b"heif" | b"mif1" | b"msf1" | b"hevc"
  )
}

fn is_video_bytes(bytes: &[u8]) -> bool {
  if bytes.len() < 12 || &bytes[4..8] != b"ftyp" {
    return false;
  }
  !is_heif_bytes(bytes)
}

fn sniff_video_ctype(bytes: &[u8]) -> Option<String> {
  if !is_video_bytes(bytes) {
    return None;
  }
  if bytes.len() >= 12 && &bytes[8..12] == b"qt  " {
    return Some("video/quicktime".into());
  }
  Some("video/mp4".into())
}

/// 已同步图片本地缩略图：只查 album.media 表
/// album 扫描时已生成缩略图入库，命中直接返回；未命中说明不在 album 范围内，返回 None 走 sidecar
fn serve_local_thumb(
  app: &AppHandle,
  asset_id: &str,
) -> Result<Option<(String, Vec<u8>)>, StatusCode> {
  let settings = load_settings(app).map_err(|_| StatusCode::UNAUTHORIZED)?;
  let apple_id = settings.apple_id.trim();
  if apple_id.is_empty() {
    return Ok(None);
  }
  let db_path = state_db_path(app).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  let conn = open_db(&db_path).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  let dest_path = get_asset_dest_path(&conn, apple_id, asset_id)
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
    .filter(|p| Path::new(p).is_file());

  let Some(dest_path) = dest_path else {
    return Ok(None);
  };

  let album_data_dir = album_settings::album_dir(app)
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

  let album_conn = album_db::open_db(&album_data_dir).map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;
  let (thumb_path, preview_path, _, _) =
    album_db::get_media_companion_paths(&album_conn, &dest_path)
      .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?;

  let cached = thumb_path.or(preview_path).filter(|p| !p.is_empty());
  let Some(cached) = cached else {
    return Ok(None);
  };

  let bytes = fs::read(&cached).map_err(|_| StatusCode::BAD_GATEWAY)?;
  if bytes.is_empty() || bytes.len() as u64 > THUMB_MAX {
    return Ok(None);
  }
  let ctype = sniff_image_ctype(&bytes).unwrap_or_else(|| {
    if cached.ends_with(".webp") {
      "image/webp".into()
    } else {
      "image/jpeg".into()
    }
  });
  Ok(Some((ctype, bytes)))
}

fn sniff_image_ctype(bytes: &[u8]) -> Option<String> {
  if bytes.len() >= 3 && bytes[0] == 0xff && bytes[1] == 0xd8 && bytes[2] == 0xff {
    return Some("image/jpeg".into());
  }
  if bytes.len() >= 8 && bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
    return Some("image/png".into());
  }
  if bytes.len() >= 12 && &bytes[0..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
    return Some("image/webp".into());
  }
  None
}

fn cache_dir(app: &AppHandle) -> Result<PathBuf, String> {
  let dir = cache_dirs::preview_cache_dir(&crate::local_store::app_data_dir(app)?);
  fs::create_dir_all(&dir).map_err(|e| format!("创建 iCloud 媒体缓存目录失败: {e}"))?;
  Ok(dir)
}

fn cache_key(asset_id: &str) -> String {
  blake3::hash(format!("thumb:{asset_id}").as_bytes())
    .to_hex()
    .to_string()
}

fn cache_bin_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.bin", cache_key(asset_id))))
}

fn ctype_meta_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.ctype", cache_key(asset_id))))
}

fn read_cache(app: &AppHandle, asset_id: &str) -> Option<(String, Vec<u8>)> {
  let bin = cache_bin_path(app, asset_id).ok()?;
  let meta = ctype_meta_path(app, asset_id).ok()?;
  if !bin.is_file() {
    return None;
  }
  let bytes = fs::read(&bin).ok()?;
  if bytes.is_empty() || bytes.len() as u64 > THUMB_MAX {
    return None;
  }
  let ctype = fs::read_to_string(&meta)
    .ok()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
    .or_else(|| sniff_image_ctype(&bytes))
    .unwrap_or_else(|| "image/jpeg".into());
  Some((ctype, bytes))
}

fn write_ctype_meta(app: &AppHandle, asset_id: &str, ctype: &str) {
  if let Ok(path) = ctype_meta_path(app, asset_id) {
    let _ = fs::write(path, ctype);
  }
}

fn original_cache_key(asset_id: &str) -> String {
  blake3::hash(format!("original:{asset_id}").as_bytes())
    .to_hex()
    .to_string()
}

fn original_src_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.src", original_cache_key(asset_id))))
}

fn original_play_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.mp4", original_cache_key(asset_id))))
}

fn original_bin_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.bin", original_cache_key(asset_id))))
}

fn original_ctype_path(app: &AppHandle, asset_id: &str) -> Result<PathBuf, String> {
  Ok(cache_dir(app)?.join(format!("{}.ctype", original_cache_key(asset_id))))
}

fn read_original_cache(app: &AppHandle, asset_id: &str) -> Option<(String, Vec<u8>)> {
  let bin = original_bin_path(app, asset_id).ok()?;
  let meta = original_ctype_path(app, asset_id).ok()?;
  if !bin.is_file() {
    return None;
  }
  let bytes = fs::read(&bin).ok()?;
  if bytes.is_empty() || bytes.len() as u64 > VIDEO_ORIGINAL_MAX {
    return None;
  }
  let ctype = fs::read_to_string(&meta)
    .ok()
    .map(|s| s.trim().to_string())
    .filter(|s| !s.is_empty())
    .or_else(|| sniff_image_ctype(&bytes))
    .or_else(|| sniff_video_ctype(&bytes))
    .unwrap_or_else(|| "image/jpeg".into());
  Some((ctype, bytes))
}

fn write_original_cache(app: &AppHandle, asset_id: &str, ctype: &str, bytes: &[u8]) {
  if let Ok(bin) = original_bin_path(app, asset_id) {
    let _ = fs::write(bin, bytes);
  }
  if let Ok(meta) = original_ctype_path(app, asset_id) {
    let _ = fs::write(meta, ctype);
  }
}

/// `id` = asset_id；`k` 接受 thumb / original
fn extract_params(uri: &tauri::http::Uri) -> Option<(String, String)> {
  let query = uri.query()?;
  let dummy = format!("http://local/?{query}");
  let parsed = reqwest::Url::parse(&dummy).ok()?;
  let mut asset_id = None;
  let mut kind = "thumb".to_string();
  for (k, v) in parsed.query_pairs() {
    if k == "id" && !v.is_empty() {
      asset_id = Some(v.into_owned());
    } else if k == "k" && !v.is_empty() {
      kind = v.into_owned();
    }
  }
  Some((asset_id?, kind))
}

#[cfg(test)]
mod tests {
  use super::sniff_image_ctype;

  #[test]
  fn sniff_jpeg_magic() {
    let bytes = [0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0];
    assert_eq!(sniff_image_ctype(&bytes).as_deref(), Some("image/jpeg"));
  }

  #[test]
  fn sniff_heic_ftyp() {
    let mut bytes = [0u8; 12];
    bytes[4..8].copy_from_slice(b"ftyp");
    bytes[8..12].copy_from_slice(b"heic");
    assert!(super::is_heif_bytes(&bytes));
    assert!(!super::is_video_bytes(&bytes));
  }
}
