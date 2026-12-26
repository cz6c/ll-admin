//! 买断授权本机侧
//! 职责：机器码采集、向授权服务激活/校验、license.token 与校验元数据读写
//! 适用：云相册备份助手一机一码
//! @note 激活与校验 HTTP 走 Rust reqwest，避开 WebView fetch 的 CORS/CSP/COEP
//! @note 每次进程启动校验一次，结果含断网宽限写入进程缓存；切页复用缓存。断网时 14 天宽限；从未成功校验过的本地 token 断网时不放行

use std::fs;
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

const TOKEN_FILE: &str = "license.token";
const META_FILE: &str = "license.meta.json";
/// 激活请求超时；本机/公网偶发慢启动，短于业务可接受等待
const ACTIVATE_TIMEOUT: Duration = Duration::from_secs(15);
/// 启动校验超时；失败则走宽限，避免长时间卡住首屏
const VERIFY_TIMEOUT: Duration = Duration::from_secs(8);
/// 断网宽限：距上次成功校验不超过 14 天仍可用
const OFFLINE_GRACE_SECS: i64 = 14 * 24 * 3600;

/// 本进程内启动校验结果，避免路由守卫每次跳转都打授权服务
static VERIFY_CACHE: Mutex<Option<LicenseState>> = Mutex::new(None);

/// 诊断包用授权概况：不触发联网校验，也不带 token 明文
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseDiagSnapshot {
  /// 有进程缓存时给出是否放行；尚未校验过则为空
  pub activated: Option<bool>,
  /// 本机机器码，便于对照激活记录
  pub machine_id: String,
  /// 下发码尾号；无 token 时为空
  pub token_tail: String,
  /// 本地是否仍留有下发码文件
  pub has_token: bool,
  /// 不能进入业务页时的说明；可进入或尚未校验时为空
  pub block_reason: String,
  /// 功能档位：standard / developer
  pub tier: String,
  /// 上次服务端校验成功的 Unix 秒
  pub last_verified_at: Option<i64>,
}

/// 授权本地状态（给前端激活页 / 路由守卫）
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LicenseState {
  /// 当前是否允许进入业务页（本地有 token 且校验/宽限通过）
  pub activated: bool,
  /// 机器码（激活上报用）
  pub machine_id: String,
  /// 下发码尾号（可选展示；未激活为空）
  pub token_tail: String,
  /// 服务端关联用户 ID；尚未校验成功时可能为空
  pub user_id: Option<i64>,
  /// 本地仍留有下发码（宽限过期或待联网校验时为 true）
  pub has_token: bool,
  /// 不能进入业务页时的说明；可进入时为空
  pub block_reason: String,
  /// 功能档位：standard / developer；未激活或撤销时为 standard
  pub tier: String,
}

/// 落盘的校验元数据
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct LicenseMeta {
  user_id: Option<i64>,
  /// 上次服务端校验成功的 Unix 秒；从未成功则为空
  last_verified_at: Option<i64>,
  /// 上次成功校验/激活拿到的档位；缺省 standard
  #[serde(default = "default_tier")]
  tier: String,
}

fn default_tier() -> String {
  "standard".into()
}

fn normalize_tier(raw: Option<&str>) -> String {
  match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
    Some("developer") => "developer".into(),
    _ => "standard".into(),
  }
}

fn token_path(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base.join(TOKEN_FILE))
}

fn meta_path(app: &AppHandle) -> Result<PathBuf, String> {
  let base = app
    .path()
    .app_data_dir()
    .map_err(|e| format!("无法解析应用数据目录: {e}"))?;
  fs::create_dir_all(&base).map_err(|e| format!("创建应用数据目录失败: {e}"))?;
  Ok(base.join(META_FILE))
}

fn read_token(app: &AppHandle) -> Result<Option<String>, String> {
  let path = token_path(app)?;
  if !path.exists() {
    return Ok(None);
  }
  let raw = fs::read_to_string(&path).map_err(|e| format!("读取授权文件失败: {e}"))?;
  let token = raw.trim().to_string();
  if token.is_empty() {
    return Ok(None);
  }
  Ok(Some(token))
}

fn write_token(app: &AppHandle, token: &str) -> Result<(), String> {
  let path = token_path(app)?;
  fs::write(&path, token.trim()).map_err(|e| format!("写入授权文件失败: {e}"))
}

fn read_meta(app: &AppHandle) -> LicenseMeta {
  let Ok(path) = meta_path(app) else {
    return LicenseMeta::default();
  };
  let Ok(raw) = fs::read_to_string(path) else {
    return LicenseMeta::default();
  };
  serde_json::from_str(&raw).unwrap_or_default()
}

fn write_meta(app: &AppHandle, meta: &LicenseMeta) -> Result<(), String> {
  let path = meta_path(app)?;
  let raw = serde_json::to_string(meta).map_err(|e| format!("序列化授权元数据失败: {e}"))?;
  fs::write(&path, raw).map_err(|e| format!("写入授权元数据失败: {e}"))
}

fn clear_meta(app: &AppHandle) {
  if let Ok(path) = meta_path(app) {
    let _ = fs::remove_file(path);
  }
}

fn token_tail_of(token: &str) -> String {
  if token.len() <= 8 {
    token.to_string()
  } else {
    token[token.len() - 8..].to_string()
  }
}

fn now_unix() -> i64 {
  chrono::Utc::now().timestamp()
}


/// 悬浮进度球创建前判断是否已激活
/// @note 缓存为空只发生在本进程尚未读过授权状态时；此时按本地凭证与宽限规则判断，不发网络请求
pub fn is_activated_for_float(app: &AppHandle) -> bool {
  if let Ok(cache) = VERIFY_CACHE.lock() {
    if let Some(cached) = cache.as_ref() {
      return cached.activated;
    }
  }
  if !matches!(read_token(app), Ok(Some(_))) {
    return false;
  }
  match read_meta(app).last_verified_at {
    // 与 offline_state 一致：尚无成功校验记录时不放行；否则看 14 天宽限
    None => false,
    Some(at) => now_unix().saturating_sub(at) <= OFFLINE_GRACE_SECS,
  }
}

fn invalidate_verify_cache() {
  if let Ok(mut cache) = VERIFY_CACHE.lock() {
    *cache = None;
  }
}

fn remember_verify_cache(state: LicenseState) -> LicenseState {
  if let Ok(mut cache) = VERIFY_CACHE.lock() {
    *cache = Some(state.clone());
  }
  state
}

/// 采集机器码：稳定字段 hash（Windows：MachineGuid + C: 卷序列号）
/// 失败时降级为 hostname，仍须可复现
pub fn collect_machine_id() -> String {
  let mut parts: Vec<String> = Vec::new();

  #[cfg(windows)]
  {
    if let Some(guid) = read_windows_machine_guid() {
      parts.push(guid);
    }
    if let Some(serial) = read_windows_volume_serial(r"C:\") {
      parts.push(serial);
    }
  }

  if let Ok(host) = hostname() {
    parts.push(host);
  }

  if parts.is_empty() {
    parts.push("unknown-machine".into());
  }

  blake3::hash(parts.join("|").as_bytes()).to_hex().to_string()
}

fn hostname() -> Result<String, ()> {
  std::env::var("COMPUTERNAME")
    .or_else(|_| std::env::var("HOSTNAME"))
    .map_err(|_| ())
}

#[cfg(windows)]
fn read_windows_machine_guid() -> Option<String> {
  use windows::core::w;
  use windows::Win32::System::Registry::{RegGetValueW, HKEY_LOCAL_MACHINE, RRF_RT_REG_SZ};

  // 直接读注册表：发布包是窗口进程，拉起 powershell 会闪控制台；卷序列号已走 Win32 API
  let mut buf = [0u16; 128];
  let mut size = std::mem::size_of_val(&buf) as u32;
  let status = unsafe {
    RegGetValueW(
      HKEY_LOCAL_MACHINE,
      w!("SOFTWARE\\Microsoft\\Cryptography"),
      w!("MachineGuid"),
      RRF_RT_REG_SZ,
      None,
      Some(buf.as_mut_ptr().cast()),
      Some(&mut size),
    )
  };
  if status.is_err() {
    return None;
  }
  let wchar_len = (size as usize / 2).min(buf.len());
  let slice = if wchar_len > 0 && buf[wchar_len - 1] == 0 {
    &buf[..wchar_len - 1]
  } else {
    &buf[..wchar_len]
  };
  let s = String::from_utf16_lossy(slice).trim().to_string();
  if s.is_empty() {
    None
  } else {
    Some(s)
  }
}

#[cfg(windows)]
fn read_windows_volume_serial(root: &str) -> Option<String> {
  use std::os::windows::ffi::OsStrExt;
  use windows::core::PCWSTR;
  use windows::Win32::Storage::FileSystem::GetVolumeInformationW;

  let wide: Vec<u16> = std::ffi::OsStr::new(root)
    .encode_wide()
    .chain(std::iter::once(0))
    .collect();
  let mut serial: u32 = 0;
  // SAFETY: 仅取卷序列号；名称缓冲区传 None
  let ok = unsafe {
    GetVolumeInformationW(
      PCWSTR(wide.as_ptr()),
      None,
      Some(&mut serial as *mut u32),
      None,
      None,
      None,
    )
  };
  if ok.is_ok() && serial != 0 {
    Some(format!("{serial:08X}"))
  } else {
    None
  }
}

/// 对齐 Nest `ResultData`：业务码在 body.code，不以 HTTP 状态为准
#[derive(Debug, Deserialize)]
struct LicenseApiBody {
  code: i32,
  msg: Option<String>,
  data: Option<LicenseApiData>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LicenseApiData {
  /// 下发码；激活成功时非空
  license_token: Option<String>,
  user_id: Option<i64>,
  /// 功能档位；旧服务端可能缺省
  tier: Option<String>,
}

enum VerifyOutcome {
  Ok { user_id: Option<i64>, tier: String },
  Rejected { message: String },
  Unreachable,
}

/// 向服务端确认 token 仍有效；网络失败与业务拒绝分开，便于走宽限
fn verify_remote(token: &str, machine_id: &str) -> VerifyOutcome {
  let url = match crate::api_base::api_base() {
    Ok(base) => format!("{base}/license/verify"),
    Err(_) => return VerifyOutcome::Unreachable,
  };
  let client = match reqwest::blocking::Client::builder().timeout(VERIFY_TIMEOUT).build() {
    Ok(c) => c,
    Err(_) => return VerifyOutcome::Unreachable,
  };
  let response = match client
    .post(&url)
    .json(&serde_json::json!({ "licenseToken": token, "machineId": machine_id }))
    .send()
  {
    Ok(r) => r,
    Err(_) => return VerifyOutcome::Unreachable,
  };
  let body: LicenseApiBody = match response.json() {
    Ok(b) => b,
    // 响应无法解析时不当作授权失效，避免服务端 5xx / 缺列时清掉本地下发码
    Err(_) => return VerifyOutcome::Unreachable,
  };
  if body.code == 200 {
    let data = body.data;
    return VerifyOutcome::Ok {
      user_id: data.as_ref().and_then(|d| d.user_id),
      tier: normalize_tier(data.as_ref().and_then(|d| d.tier.as_deref())),
    };
  }
  // 仅服务端明确判定授权无效时清本地凭证；500/未进白名单等走离线宽限
  if matches!(body.code, 4002 | 4004 | 4005) {
    return VerifyOutcome::Rejected {
      message: body
        .msg
        .unwrap_or_else(|| format!("授权校验失败（{}）", body.code)),
    };
  }
  VerifyOutcome::Unreachable
}

fn offline_state(machine_id: String, token: &str, meta: &LicenseMeta) -> LicenseState {
  let tail = token_tail_of(token);
  let tier = normalize_tier(Some(meta.tier.as_str()));
  match meta.last_verified_at {
    // 从未成功向服务端校验过的本地 token 不放行，避免伪造的本地凭证离线绕过
    None => LicenseState {
      activated: false,
      machine_id,
      token_tail: tail,
      user_id: meta.user_id,
      has_token: true,
      block_reason: "授权尚未通过服务端校验，请联网后重试".into(),
      tier,
    },
    Some(at) if now_unix().saturating_sub(at) <= OFFLINE_GRACE_SECS => LicenseState {
      activated: true,
      machine_id,
      token_tail: tail,
      user_id: meta.user_id,
      has_token: true,
      block_reason: String::new(),
      tier,
    },
    Some(_) => LicenseState {
      activated: false,
      machine_id,
      token_tail: tail,
      user_id: meta.user_id,
      has_token: true,
      block_reason: "授权校验已超过 14 天，请联网后重试".into(),
      tier,
    },
  }
}

/// 诊断导出用：优先进程缓存，否则只读本机 token/meta，不打授权服务
pub fn snapshot_for_diag(app: &AppHandle) -> LicenseDiagSnapshot {
  if let Ok(cache) = VERIFY_CACHE.lock() {
    if let Some(cached) = cache.as_ref() {
      let meta = read_meta(app);
      return LicenseDiagSnapshot {
        activated: Some(cached.activated),
        machine_id: cached.machine_id.clone(),
        token_tail: cached.token_tail.clone(),
        has_token: cached.has_token,
        block_reason: cached.block_reason.clone(),
        tier: cached.tier.clone(),
        last_verified_at: meta.last_verified_at,
      };
    }
  }

  let machine_id = collect_machine_id();
  let meta = read_meta(app);
  match read_token(app) {
    Ok(Some(token)) => LicenseDiagSnapshot {
      activated: None,
      machine_id,
      token_tail: token_tail_of(&token),
      has_token: true,
      block_reason: String::new(),
      tier: normalize_tier(Some(meta.tier.as_str())),
      last_verified_at: meta.last_verified_at,
    },
    _ => LicenseDiagSnapshot {
      activated: Some(false),
      machine_id,
      token_tail: String::new(),
      has_token: false,
      block_reason: String::new(),
      tier: "standard".into(),
      last_verified_at: meta.last_verified_at,
    },
  }
}

/// 读取本机授权状态
/// @param force true 时跳过进程缓存并重新向授权服务校验（激活页「重新校验授权」）
fn resolve_state(app: &AppHandle, force: bool) -> Result<LicenseState, String> {
  if !force {
    if let Ok(cache) = VERIFY_CACHE.lock() {
      if let Some(cached) = cache.as_ref() {
        log::debug!("license: get_state cache hit activated={}", cached.activated);
        return Ok(cached.clone());
      }
    }
  }

  let machine_id = collect_machine_id();
  let Some(token) = read_token(app)? else {
    log::info!("license: get_state no local token");
    return Ok(remember_verify_cache(LicenseState {
      activated: false,
      machine_id,
      token_tail: String::new(),
      user_id: None,
      has_token: false,
      block_reason: String::new(),
    tier: "standard".into(),
    }));
  };

  let mut meta = read_meta(app);
  match verify_remote(&token, &machine_id) {
    VerifyOutcome::Ok { user_id, tier } => {
      meta.user_id = user_id.or(meta.user_id);
      meta.tier = tier;
      meta.last_verified_at = Some(now_unix());
      write_meta(app, &meta)?;
      log::info!("license: verify ok");
      Ok(remember_verify_cache(LicenseState {
        activated: true,
        machine_id,
        token_tail: token_tail_of(&token),
        user_id: meta.user_id,
        has_token: true,
        block_reason: String::new(),
      tier: meta.tier.clone(),
      }))
    }
    VerifyOutcome::Rejected { message } => {
      // 服务端明确拒绝：清本地凭证，避免重置/吊销后继续用旧 token
      log::warn!("license: verify rejected: {message}");
      let _ = fs::remove_file(token_path(app)?);
      clear_meta(app);
      Ok(remember_verify_cache(LicenseState {
        activated: false,
        machine_id,
        token_tail: String::new(),
        user_id: None,
        has_token: false,
        block_reason: message,
      tier: "standard".into(),
      }))
    }
    // 断网宽限也写入进程缓存：切页只读内存，避免每次跳转都等授权超时
    // 联网后的重新确认留给下次启动，或激活页强制校验
    VerifyOutcome::Unreachable => {
      log::warn!("license: verify unreachable, fallback offline grace");
      Ok(remember_verify_cache(offline_state(machine_id, &token, &meta)))
    }
  }
}

/// 向服务端激活并落盘下发码；机器码由本机采集，不信任前端传入
fn activate_and_store(app: &AppHandle, code: &str) -> Result<String, String> {
  let code = code.trim();
  if code.is_empty() {
    return Err("请输入激活码".into());
  }
  log::info!("license: activate start");
  let machine_id = collect_machine_id();
  let url = format!("{}/license/activate", crate::api_base::api_base()?);
  let client = reqwest::blocking::Client::builder()
    .timeout(ACTIVATE_TIMEOUT)
    .build()
    .map_err(|e| format!("创建激活客户端失败: {e}"))?;

  let response = client
    .post(&url)
    .json(&serde_json::json!({ "code": code, "machineId": machine_id }))
    .send()
    .map_err(|e| {
      log::warn!("license: activate unreachable: {e}");
      format!("激活服务不可用: {e}")
    })?;

  let status = response.status();
  let body: LicenseApiBody = response
    .json()
    .map_err(|e| format!("激活响应无法解析（HTTP {status}）: {e}"))?;

  if body.code != 200 {
    let err = body.msg.unwrap_or_else(|| format!("激活失败（{}）", body.code));
    log::warn!("license: activate failed code={}: {err}", body.code);
    return Err(err);
  }
  let data = body.data.ok_or_else(|| "激活成功但未返回数据".to_string())?;
  let token = data
    .license_token
    .map(|t| t.trim().to_string())
    .filter(|t| !t.is_empty())
    .ok_or_else(|| "激活成功但未返回下发码".to_string())?;

  write_token(app, &token)?;
  write_meta(
    app,
    &LicenseMeta {
      user_id: data.user_id,
      last_verified_at: Some(now_unix()),
      tier: normalize_tier(data.tier.as_deref()),
    },
  )?;
  invalidate_verify_cache();
  log::info!("license: activate ok");
  Ok(token)
}

/// 读取本机授权状态
/// @param force 缺省 false：命中进程缓存则不联网；true 时跳过缓存重新校验
#[tauri::command]
pub async fn license_get_state(app: AppHandle, force: Option<bool>) -> Result<LicenseState, String> {
  let force = force.unwrap_or(false);
  tokio::task::spawn_blocking(move || resolve_state(&app, force))
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

/// 在线激活：前端只传激活码；HTTP 与落盘在本机完成
#[tauri::command]
pub async fn license_activate(app: AppHandle, code: String) -> Result<String, String> {
  tokio::task::spawn_blocking(move || activate_and_store(&app, &code))
    .await
    .map_err(|e| format!("后台任务失败: {e}"))?
}

#[tauri::command]
pub async fn license_clear_token(app: AppHandle) -> Result<(), String> {
  tokio::task::spawn_blocking(move || {
    let path = token_path(&app)?;
    if path.exists() {
      fs::remove_file(&path).map_err(|e| format!("清除授权文件失败: {e}"))?;
    }
    clear_meta(&app);
    invalidate_verify_cache();
    log::info!("license: token cleared");
    Ok(())
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}

#[cfg(all(test, windows))]
mod tests {
  fn meta_with(last_verified_at: Option<i64>) -> super::LicenseMeta {
    super::LicenseMeta {
      user_id: Some(1),
      last_verified_at,
      tier: "standard".into(),
    }
  }

  #[test]
  fn offline_without_successful_verify_is_not_activated() {
    let state = super::offline_state("m".into(), "token-12345678", &meta_with(None));
    assert!(!state.activated);
    assert!(state.has_token);
  }

  #[test]
  fn offline_within_14_day_grace_stays_activated() {
    let now = super::now_unix();
    let recent = super::offline_state("m".into(), "token-12345678", &meta_with(Some(now - 3600)));
    assert!(recent.activated);
    let edge = super::offline_state(
      "m".into(),
      "token-12345678",
      &meta_with(Some(now - super::OFFLINE_GRACE_SECS + 60)),
    );
    assert!(edge.activated);
    let expired = super::offline_state(
      "m".into(),
      "token-12345678",
      &meta_with(Some(now - super::OFFLINE_GRACE_SECS - 60)),
    );
    assert!(!expired.activated);
  }

  #[test]
  fn machine_guid_readable_from_registry() {
    let guid = super::read_windows_machine_guid().expect("MachineGuid");
    assert!(!guid.is_empty());
    assert!(guid.contains('-'));
  }
}
