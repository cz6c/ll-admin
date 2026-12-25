//! 相册数据类型
//! 职责：定义设置、媒体文件、分组等结构体

use serde::{Deserialize, Serialize};

/// 缩略图规则代际。目录已不再带 vN；改 size / cache_key 公式须 bump，并清 `<appData>/thumbs` 与 DB 缓存路径
/// - v4: cache_key 曾混入本常量；discover 复用 DB 绝对路径，与 hash 无关
/// - v5: cache_key 仅 stem + modified + size
#[allow(dead_code)] // 扫描不再按目录代际作废缓存；保留常量供改规则时对照
pub const ALBUM_CACHE_VERSION: u32 = 5;

/// 缩略图生成参数（传给 `generate_thumbnail` 的 size；实际 WebP 边长 = max(size×2, 256) = 316）
/// 与前端 `ALBUM_THUMB_GENERATE_SIZE` 对齐；非用户设置——改则须 bump `ALBUM_CACHE_VERSION`
pub const ALBUM_THUMB_GENERATE_SIZE: u32 = 158;

/// 相册设置（持久化到主目录 `app.db` 的 `settings.rootDir`）
/// @note 旧 JSON 若含 `thumbSize` 会被忽略（已改为编译期常量）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSettings {
  /// 相册根目录绝对路径
  pub root_dir: String,
}

/// 预览缓存占用（HEIC 全尺寸 JPEG + 播放代理 + iCloud 云预览；不含宫格缩略图）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PreviewCacheStats {
  /// 预览缓存目录合计字节数
  pub bytes: u64,
}

impl Default for AlbumSettings {
  fn default() -> Self {
    Self {
      root_dir: String::new(),
    }
  }
}

/// 媒体类型
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum MediaKind {
  /// 普通图片
  Image,
  /// 普通视频
  Video,
  /// iPhone 实况照片（JPG+MOV 配对）
  LivePhoto,
}

/// 单个媒体文件
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaFile {
  /// 文件绝对路径
  pub path: String,
  /// 文件名（含扩展名）
  pub name: String,
  /// 媒体类型
  pub kind: MediaKind,
  /// 文件大小（字节）
  pub size: u64,
  /// 修改时间（Unix 秒）
  pub modified: i64,
  /// 扩展名（小写，不含点）
  pub ext: String,
  /// 网格缩略图缓存绝对路径（前端 `convertFileSrc`）
  pub thumb_path: Option<String>,
  /// HEIC/HEIF 全尺寸预览缓存路径（懒加载，打开查看器时生成）
  pub preview_path: Option<String>,
  /// HEVC 播放代理 MP4；普通视频为 path 的代理，Live 为 video_path(mov) 的代理
  pub playback_path: Option<String>,
  /// 实况照片配对的视频路径（仅 LivePhoto 有值）
  pub video_path: Option<String>,
  /// 拍摄时间（ISO/可解析串）；下载入库或 EXIF/文件名补空，或用户批量覆盖
  pub capture_at: Option<String>,
  /// 拍摄时间来源：`origin` / `exif` / `filename` / `user`；未写入前为空
  pub capture_at_source: Option<String>,
  /// 是否已跑过拍摄时间探测
  #[serde(default)]
  pub capture_at_probed: bool,
  /// 相对相册根的目录（`.` 为根）；供列表目录筛选
  #[serde(default = "default_rel_dir")]
  pub rel_dir: String,
  /// 拍摄设备（EXIF Make+Model）；仅缺省时由 EXIF 补写
  pub camera: Option<String>,
  /// 像素宽（优先缩略图解码）
  pub width: Option<u32>,
  /// 像素高（优先缩略图解码）
  pub height: Option<u32>,
  /// 视频时长（毫秒，仅普通视频）；None=未探测，0=已探测但读不到（不再重试）
  #[serde(default)]
  pub duration_ms: Option<u64>,
  /// 来源图库键：`icloud` / `qzone` / `local`（discover 回填后本地为 `local`，不再长期为 None）
  pub origin: Option<String>,
  /// 云端 asset id（与 sync 表 asset_id 对应；断层后仍可追溯）
  pub origin_asset_id: Option<String>,
  /// 云端账号：Apple ID / QQ 号
  pub origin_account: Option<String>,
  /// QQ 相册名等
  pub origin_album: Option<String>,
  /// 云侧原始文件名；落盘名是时间+哈希，恢复原名时读本列。旧行未回填则为空
  pub origin_filename: Option<String>,
  /// iCloud 加入图库时间
  pub added_at: Option<String>,
  pub latitude: Option<f64>,
  pub longitude: Option<f64>,
}

fn default_rel_dir() -> String {
  ".".to_string()
}

/// 同步下载成功后写入 media.db 的入库载荷（与 sync 表此后断层）
#[derive(Debug, Clone)]
pub struct SyncedMediaIngress {
  pub path: String,
  /// `icloud` | `qzone`
  pub origin: String,
  pub origin_asset_id: String,
  pub origin_account: String,
  pub origin_album: Option<String>,
  /// 云侧原始文件名（assets.original_filename）；下载入库后 catalog 硬删也不丢
  pub origin_filename: Option<String>,
  /// 云端 catalog 拍摄时间；写入本表时 source=`origin`
  pub origin_capture_at: Option<String>,
  pub added_at: Option<String>,
  pub latitude: Option<f64>,
  pub longitude: Option<f64>,
}

/// 目录分组
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaGroup {
  /// 目录名（最后一级）
  pub dir_name: String,
  /// 目录绝对路径
  pub dir_path: String,
  /// 相对于根目录的路径（根目录本身为 "."）
  pub rel_path: String,
  /// 该目录下的媒体文件列表
  pub files: Vec<MediaFile>,
}

/// 相册扫描进度事件负载（`album://scan-progress`）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumScanProgressPayload {
  /// `discover`：遍历文件；`thumbnails`：生成缩略图；`live-proxy`：实况预热
  pub phase: String,
  pub done: u32,
  pub total: u32,
  /// 本阶段预览生成失败数（仅 thumbnails 收尾时带；前端最多 toast 一次）
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub failed: Option<u32>,
}

/// 单张缩略图就绪事件（`album://thumb-ready`）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumThumbReadyPayload {
  pub path: String,
  pub thumb_path: Option<String>,
  pub preview_path: Option<String>,
  /// 缩略图后解析到的拍摄时间；仅回填元数据时路径字段可为 None
  pub capture_at: Option<String>,
  pub capture_at_source: Option<String>,
  pub capture_at_probed: Option<bool>,
  pub camera: Option<String>,
  pub width: Option<u32>,
  pub height: Option<u32>,
  /// Live mov / 视频播放代理；path 为 still（Live）或视频自身
  pub playback_path: Option<String>,
  /// 普通视频时长回填（毫秒）；0 表示探测失败
  #[serde(default, skip_serializing_if = "Option::is_none")]
  pub duration_ms: Option<u64>,
}

/// 批量修改拍摄时间：单条 path → 目标时间
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSetCaptureAtItem {
  pub path: String,
  /// 目标时间（可解析串，如 `2008-01-01T00:00:00`）
  pub capture_at: String,
}

/// 批量修改拍摄时间：可覆盖已有值；可选写 JPEG EXIF；同步风格文件名改前缀
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSetCaptureAtRequest {
  pub items: Vec<AlbumSetCaptureAtItem>,
  /// 是否同步写入原文件 EXIF（当前仅 JPEG）
  #[serde(default)]
  pub write_exif: bool,
}

/// 批量修改拍摄时间结果
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumSetCaptureAtResult {
  pub updated: u32,
  /// 路径不存在 / 时间非法 / 改名冲突
  pub rejected: u32,
  /// 成功写入 EXIF 的文件数（writeExif=false 时为 0）
  pub exif_written: u32,
  /// EXIF 写入失败或格式不支持
  pub exif_failed: u32,
  /// 因改文件名前缀而变更的路径（前端需换 key）
  #[serde(default)]
  pub renames: Vec<AlbumPathRename>,
}

/// 修改拍摄时间导致的路径变更
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumPathRename {
  pub from: String,
  pub to: String,
}

/// `album_ensure_playback` 返回：可播放路径 + 可选 ffmpeg 探测分辨率（单独视频落库用）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AlbumPlaybackResult {
  /// WebView 可播路径（原文件或 `_play.mp4` 代理）
  pub path: String,
  pub width: Option<u32>,
  pub height: Option<u32>,
}

/// 重复清理弹窗：单侧文件（正本或 legacy）
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateFileSide {
  /// 主文件绝对路径（Live 为 still；仅 mov 时为 mov）
  pub path: String,
  /// 文件名
  pub name: String,
  /// 扩展名（小写）
  pub ext: String,
  /// Live 配对 mov 路径
  pub video_path: Option<String>,
  /// 网格缩略图或 HEIC 预览缓存（供 WebView 展示）
  pub thumb_path: Option<String>,
}

/// 重复清理：匹配置信度（主文件内容哈希已相同后的细分）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum DuplicateMatchConfidence {
  /// 主文件哈希相同，但 Live mov 缺失或 mov 哈希不一致
  Medium,
  /// 主文件（及 Live mov）内容哈希一致
  High,
}

/// 重复清理：一组内单个可删 legacy 副本
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateLegacyItem {
  pub duplicate: DuplicateFileSide,
  pub incomplete: bool,
  pub incomplete_note: Option<String>,
  pub confidence: DuplicateMatchConfidence,
  /// 正本主文件字节数（Live 为 still）
  pub canonical_size: u64,
  /// 副本主文件字节数
  pub duplicate_size: u64,
}

/// 一组本地重复：按主文件内容哈希归组后选出的正本 + 可删副本
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
  /// 展示键（优先原名 stem；归组实际按 BLAKE3）
  pub content_key: String,
  /// `photo` / `video` / `live`
  pub media_kind: String,
  /// 正本对应的 iCloud asset_id；无落库时为 `hash:{prefix}`
  pub asset_id: String,
  /// 保留侧（优先 sync 库已落库路径）
  pub canonical: DuplicateFileSide,
  /// 可删副本（默认可勾选删除）
  pub duplicates: Vec<DuplicateLegacyItem>,
  /// 同组内存在多个不同落库 asset_id
  pub ambiguous_stem: bool,
}
