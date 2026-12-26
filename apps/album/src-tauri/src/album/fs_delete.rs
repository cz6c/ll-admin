//! 本地文件删除策略
//! 职责：原媒体进系统回收站；缩略图等派生缓存永久删除
//! 适用：`album_delete_local`、discover 同步索引时清孤儿缓存

use std::path::{Path, PathBuf};

use super::cache_dirs;
use super::thumbnail;

/// 原媒体移入系统回收站（可还原）；失败时回退永久删除并打日志
pub fn trash_original_file(path: &Path) -> Result<(), String> {
  if !path.is_file() {
    return Ok(());
  }
  match move_to_recycle_bin(path) {
    Ok(()) => Ok(()),
    Err(e) => {
      // 某些网络盘/权限场景回收站不可用；回退永久删，避免清理流程卡死
      log::warn!("移入回收站失败，改为永久删除 {}: {e}", path.display());
      std::fs::remove_file(path)
        .map_err(|err| format!("删除文件失败 {}: {err}", path.display()))
    }
  }
}

/// 缓存文件永久删除（缩略图/预览/播放代理，不进回收站）
pub fn purge_cache_file(path: &Path) {
  if path.is_file() {
    let _ = std::fs::remove_file(path);
  }
}

fn push_unique(to: &mut Vec<PathBuf>, path: PathBuf) {
  if !to.iter().any(|x| x == &path) {
    to.push(path);
  }
}

/// 附上 DB 记录的 playback 与磁盘探测到的 `_play.mp4`
fn append_playback_caches(
  to_remove: &mut Vec<PathBuf>,
  album_data_dir: &Path,
  source_path: &str,
  db_playback: Option<&str>,
) {
  if let Some(p) = db_playback.map(str::trim).filter(|s| !s.is_empty()) {
    push_unique(to_remove, PathBuf::from(p));
  }
  let cache_dir = cache_dirs::preview_cache_dir(cache_dirs::app_data_from_album_dir(album_data_dir));
  if let Some(derived) = thumbnail::probe_playback_cache(&cache_dir, source_path) {
    push_unique(to_remove, PathBuf::from(derived));
  }
}

/**
 * 收集应永久删除的派生缓存（不含原图 / Live mov）
 * @note 小图复用原路径作 thumb 时会被 originals 过滤，避免误删
 */
pub fn collect_derived_cache_paths(
  album_data_dir: &Path,
  media_path: &str,
  thumb: Option<&str>,
  preview: Option<&str>,
  video_path: Option<&str>,
  playback: Option<&str>,
) -> Vec<PathBuf> {
  let media_path = media_path.trim();
  let mut originals: Vec<PathBuf> = vec![PathBuf::from(media_path)];
  let video = video_path
    .map(str::trim)
    .filter(|s| !s.is_empty() && *s != media_path);
  if let Some(v) = video {
    originals.push(PathBuf::from(v));
  }

  let mut caches: Vec<PathBuf> = Vec::new();
  for p in [thumb, preview, playback].into_iter().flatten() {
    let p = p.trim();
    if p.is_empty() {
      continue;
    }
    let pb = PathBuf::from(p);
    if originals.iter().any(|o| o == &pb) {
      continue;
    }
    push_unique(&mut caches, pb);
  }

  if let Some(v) = video {
    append_playback_caches(&mut caches, album_data_dir, v, None);
  }
  append_playback_caches(&mut caches, album_data_dir, media_path, None);

  // 上面 probe 可能与 playback 参数重复；playback 已在首轮加入
  // 再探测一次无害（push_unique）
  caches
}

/// 批量永久删除派生缓存文件
pub fn purge_derived_cache_paths(paths: &[PathBuf]) {
  for p in paths {
    purge_cache_file(p);
  }
}

/**
 * 清掉缩略图/预览目录里 0 字节文件，以及数据库不再引用的相册派生缓存
 * @note 不删 `.partial`（可能正被写入）；预览目录里的 iCloud 云缓存不按 media.db 扫孤儿
 */
pub fn sweep_orphan_caches(album_data_dir: &Path, referenced: &[String]) {
  use std::collections::HashSet;
  let app_data = cache_dirs::app_data_from_album_dir(album_data_dir);
  let referenced: HashSet<String> = referenced.iter().map(|p| normalize_cache_key(Path::new(p))).collect();
  // 缩略图目录整夹按 media.db 引用清孤儿
  sweep_dir_orphans(&cache_dirs::thumbs_dir(app_data), &referenced, |_| true);
  // 预览目录只清相册派生文件；iCloud `.bin/.ctype/.src/.mp4` 不在 media.db，不能当孤儿删
  sweep_dir_orphans(
    &cache_dirs::preview_cache_dir(app_data),
    &referenced,
    cache_dirs::is_album_preview_name,
  );
}

fn sweep_dir_orphans(
  cache_dir: &Path,
  referenced: &std::collections::HashSet<String>,
  include: fn(&str) -> bool,
) {
  let Ok(entries) = std::fs::read_dir(cache_dir) else {
    return;
  };
  for entry in entries.flatten() {
    let path = entry.path();
    if !path.is_file() {
      continue;
    }
    let name = entry.file_name();
    let name = name.to_string_lossy();
    if name.ends_with(".partial") {
      continue;
    }
    if !include(&name) {
      continue;
    }
    let empty = std::fs::metadata(&path).map(|m| m.len() == 0).unwrap_or(false);
    if empty || !referenced.contains(&normalize_cache_key(&path)) {
      purge_cache_file(&path);
    }
  }
}

fn normalize_cache_key(path: &Path) -> String {
  path.to_string_lossy().replace('\\', "/").to_lowercase()
}

fn preview_cache_dir_for(album_data_dir: &Path) -> PathBuf {
  cache_dirs::preview_cache_dir(cache_dirs::app_data_from_album_dir(album_data_dir))
}

/// 统计预览缓存占用（整夹：HEIC JPEG、播放代理、iCloud 云预览）；目录不存在视为 0
pub fn preview_cache_bytes(album_data_dir: &Path) -> u64 {
  cache_dirs::dir_bytes(&preview_cache_dir_for(album_data_dir))
}

/// 清空预览缓存目录，保留宫格缩略图
/// @note 只扫 `<appData>/previewCache`，不会碰到相册根里的原件
pub fn clear_preview_cache_files(album_data_dir: &Path) -> Result<u64, String> {
  cache_dirs::clear_preview_cache_dir(&preview_cache_dir_for(album_data_dir))
}

/// 去掉 Windows verbatim 前缀（`\?C:` / `\?UNCservershare`），便于比较
fn strip_verbatim(path: PathBuf) -> PathBuf {
  let s = path.to_string_lossy().into_owned();
  if let Some(rest) = s.strip_prefix(r"\?UNC") {
    return PathBuf::from(format!(r"\{rest}"));
  }
  if let Some(rest) = s.strip_prefix(r"\?") {
    return PathBuf::from(rest);
  }
  path
}

/// 解析为可比较的绝对路径：存在时取真实路径（解开符号链接/junction）；
/// 不存在时解析最近的已存在祖先再拼回剩余部分，剩余部分里的 `..` 按词法折叠
fn resolve_for_compare(path: &Path) -> Option<PathBuf> {
  if !path.is_absolute() {
    return None;
  }
  let mut probe = path.to_path_buf();
  let mut tail: Vec<std::ffi::OsString> = Vec::new();
  loop {
    if let Ok(real) = std::fs::canonicalize(&probe) {
      let mut out = strip_verbatim(real);
      for part in tail.iter().rev() {
        if part == ".." {
          out.pop();
        } else if part != "." {
          out.push(part);
        }
      }
      return Some(out);
    }
    let name = probe.file_name()?.to_os_string();
    if !probe.pop() {
      return None;
    }
    tail.push(name);
  }
}

fn compare_key(path: &Path) -> String {
  let s = path.to_string_lossy().replace('/', "\\");
  let s = s.trim_end_matches('\\').to_string();
  if cfg!(windows) {
    s.to_lowercase()
  } else {
    s
  }
}

/// `path` 是否位于任一 `roots` 目录之内（不含根本身）；相对路径、含 `..` 逃逸、大小写与分隔符差异都已处理
pub fn is_within_any_root(path: &Path, roots: &[PathBuf]) -> bool {
  let Some(target) = resolve_for_compare(path) else {
    return false;
  };
  let target = compare_key(&target);
  roots.iter().any(|root| {
    let Some(root) = resolve_for_compare(root) else {
      return false;
    };
    let root = compare_key(&root);
    !root.is_empty() && target.starts_with(&format!("{root}\\"))
  })
}

#[cfg(windows)]
fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
  use std::os::windows::ffi::OsStrExt;
  use windows::core::PCWSTR;
  use windows::Win32::UI::Shell::{
    SHFileOperationW, FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT,
    SHFILEOPSTRUCTW,
  };

  // SHFileOperation 要求 pFrom 为双 NUL 结尾的路径列表
  let mut from: Vec<u16> = path.as_os_str().encode_wide().collect();
  from.push(0);
  from.push(0);

  let flags = (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_NOERRORUI.0 | FOF_SILENT.0) as u16;
  let mut file_op = SHFILEOPSTRUCTW {
    hwnd: Default::default(),
    wFunc: FO_DELETE,
    pFrom: PCWSTR(from.as_ptr()),
    pTo: PCWSTR::null(),
    fFlags: flags,
    fAnyOperationsAborted: false.into(),
    hNameMappings: std::ptr::null_mut(),
    lpszProgressTitle: PCWSTR::null(),
  };

  // SAFETY: from 在本次调用期间保持有效；结构体字段均已初始化
  let code = unsafe { SHFileOperationW(&mut file_op) };
  if code != 0 || file_op.fAnyOperationsAborted.as_bool() {
    return Err(format!(
      "SHFileOperation 失败 code={code} aborted={}",
      file_op.fAnyOperationsAborted.as_bool()
    ));
  }
  Ok(())
}

#[cfg(not(windows))]
fn move_to_recycle_bin(path: &Path) -> Result<(), String> {
  // 非 Windows：无统一回收站 API，退化为永久删除（CS 主目标为 Win）
  std::fs::remove_file(path).map_err(|e| format!("删除文件失败 {}: {e}", path.display()))
}

#[cfg(test)]
mod tests {
  #[test]
  fn within_root_handles_case_separators_and_parent_escape() {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let base = std::env::temp_dir().join(format!("album_within_root_{nanos}"));
    let root = base.join("Album");
    std::fs::create_dir_all(root.join("iCloudSync")).expect("root");
    std::fs::create_dir_all(base.join("AlbumOther")).expect("sibling");
    let inside = root.join("iCloudSync").join("a.jpg");
    std::fs::write(&inside, b"x").expect("write");
    let outside = base.join("secret.txt");
    std::fs::write(&outside, b"x").expect("write");
    let roots = vec![root.clone()];

    assert!(is_within_any_root(&inside, &roots));
    // 尚不存在的文件也按所在目录判断
    assert!(is_within_any_root(&root.join("missing").join("b.jpg"), &roots));
    if cfg!(windows) {
      let mixed = inside.to_string_lossy().replace('\\', "/").to_uppercase();
      assert!(is_within_any_root(Path::new(&mixed), &roots));
    }
    // `..` 逃逸到根外
    let escape = root.join("..").join("secret.txt");
    assert!(!is_within_any_root(&escape, &roots));
    let escape_missing = root.join("missing").join("..").join("..").join("secret.txt");
    assert!(!is_within_any_root(&escape_missing, &roots));
    // 同前缀的兄弟目录不算在内
    assert!(!is_within_any_root(&base.join("AlbumOther").join("c.jpg"), &roots));
    assert!(!is_within_any_root(&outside, &roots));
    assert!(!is_within_any_root(&root, &roots));
    assert!(!is_within_any_root(Path::new("relative/a.jpg"), &roots));
    assert!(!is_within_any_root(&inside, &[]));
    let _ = std::fs::remove_dir_all(&base);
  }

  use super::*;
  use std::time::{SystemTime, UNIX_EPOCH};

  #[test]
  fn purge_cache_removes_file() {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let path = std::env::temp_dir().join(format!("album_purge_cache_{nanos}.tmp"));
    std::fs::write(&path, b"cache").expect("write");
    assert!(path.is_file());
    purge_cache_file(&path);
    assert!(!path.is_file());
  }

  #[test]
  fn preview_cache_clear_keeps_webp_thumbs() {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let app_data = std::env::temp_dir().join(format!("album_preview_cache_{nanos}"));
    let album = app_data.join("album");
    let thumbs = cache_dirs::thumbs_dir(&app_data);
    let preview_dir = cache_dirs::preview_cache_dir(&app_data);
    std::fs::create_dir_all(&album).expect("album dir");
    std::fs::create_dir_all(&thumbs).expect("thumbs dir");
    std::fs::create_dir_all(&preview_dir).expect("preview dir");
    let thumb = thumbs.join("a.webp");
    let preview = preview_dir.join("b_full.jpg");
    let play = preview_dir.join("c_play.mp4");
    let cloud = preview_dir.join("d.bin");
    std::fs::write(&thumb, b"thumb").expect("thumb");
    std::fs::write(&preview, b"preview-bytes").expect("preview");
    std::fs::write(&play, b"play").expect("play");
    std::fs::write(&cloud, b"icloud").expect("cloud");
    assert_eq!(preview_cache_bytes(&album), 23);
    clear_preview_cache_files(&album).expect("clear");
    assert!(thumb.is_file());
    assert!(!preview.is_file());
    assert!(!play.is_file());
    assert!(!cloud.is_file());
    assert_eq!(preview_cache_bytes(&album), 0);
    let _ = std::fs::remove_dir_all(&app_data);
  }

  #[test]
  fn sweep_keeps_icloud_preview_files() {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let app_data = std::env::temp_dir().join(format!("album_sweep_preview_{nanos}"));
    let album = app_data.join("album");
    let preview_dir = cache_dirs::preview_cache_dir(&app_data);
    std::fs::create_dir_all(&album).expect("album dir");
    std::fs::create_dir_all(&preview_dir).expect("preview dir");
    let orphan = preview_dir.join("gone_full.jpg");
    let cloud = preview_dir.join("keep.bin");
    std::fs::write(&orphan, b"orphan").expect("orphan");
    std::fs::write(&cloud, b"icloud").expect("cloud");
    sweep_orphan_caches(&album, &[]);
    assert!(!orphan.is_file());
    assert!(cloud.is_file());
    let _ = std::fs::remove_dir_all(&app_data);
  }

  #[test]
  fn collect_skips_original_reused_as_thumb() {
    let album = std::env::temp_dir().join("album_collect_skip_orig");
    let media = album.join("a.jpg");
    let paths = collect_derived_cache_paths(
      &album,
      media.to_str().unwrap(),
      Some(media.to_str().unwrap()),
      None,
      None,
      None,
    );
    assert!(paths.is_empty());
  }

  #[cfg(windows)]
  #[test]
  fn trash_original_moves_file_off_disk() {
    let nanos = SystemTime::now()
      .duration_since(UNIX_EPOCH)
      .expect("time")
      .as_nanos();
    let path = std::env::temp_dir().join(format!("album_trash_orig_{nanos}.tmp"));
    std::fs::write(&path, b"original").expect("write");
    assert!(path.is_file());
    trash_original_file(&path).expect("trash");
    assert!(!path.is_file());
  }
}
