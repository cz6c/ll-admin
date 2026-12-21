//! 后端 API 根地址
//! 职责：激活、埋点等出站 HTTP 共用 `VITE_BASE_URL`
//! 适用：云相册备份助手 CS
//! @note 编译期由 build.rs 从 album `.env.*` 注入；运行时同名环境变量可覆盖，便于本机临时改址

/// 规范化根地址：去空白与尾斜杠；非绝对 http(s) 视为未配置
fn normalize_api_base(raw: &str) -> Option<String> {
  let trimmed = raw.trim().trim_end_matches('/').to_string();
  if trimmed.starts_with("http://") || trimmed.starts_with("https://") {
    Some(trimmed)
  } else {
    None
  }
}

/// 读取后端根地址：运行时 `VITE_BASE_URL` 优先，否则用编译期注入值
pub fn api_base() -> Result<String, String> {
  if let Ok(raw) = std::env::var("VITE_BASE_URL") {
    if let Some(base) = normalize_api_base(&raw) {
      return Ok(base);
    }
  }
  option_env!("VITE_BASE_URL")
    .and_then(normalize_api_base)
    .ok_or_else(|| "未配置有效的 VITE_BASE_URL（须为 http/https 绝对地址）".into())
}
