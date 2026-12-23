fn main() {
  // 仅改 icons 时默认不会触发重编，exe 内嵌图标会一直是旧的
  println!("cargo:rerun-if-changed=icons/icon.ico");
  println!("cargo:rerun-if-changed=icons/icon.png");
  println!("cargo:rerun-if-changed=icons/32x32.png");
  println!("cargo:rerun-if-changed=icons/128x128.png");
  println!("cargo:rerun-if-changed=icons/128x128@2x.png");
  println!("cargo:rerun-if-changed=icons/ccode-icon-b.png");
  println!("cargo:rerun-if-changed=resources/icloud-sync-agent");
  println!("cargo:rerun-if-changed=resources/icloud-sync-agent.exe");
  println!("cargo:rerun-if-changed=resources/ffmpeg.exe");
  inject_vite_base_url();
  tauri_build::build()
}

/// 把 album `.env.*` 的 `VITE_BASE_URL` 注入 crate，供激活/埋点等 Rust HTTP 共用
/// debug 读 development，release 读 production；编译期进程环境可覆盖（预发包）
fn inject_vite_base_url() {
  let manifest_dir = std::path::PathBuf::from(std::env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
  let album_root = manifest_dir.parent().expect("album root");
  for name in [".env.development", ".env.production", ".env.staging"] {
    println!("cargo:rerun-if-changed={}", album_root.join(name).display());
  }
  println!("cargo:rerun-if-env-changed=VITE_BASE_URL");

  if let Ok(raw) = std::env::var("VITE_BASE_URL") {
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if !trimmed.is_empty() {
      assert_absolute_http(&trimmed);
      println!("cargo:rustc-env=VITE_BASE_URL={trimmed}");
      return;
    }
  }

  let profile = std::env::var("PROFILE").unwrap_or_default();
  let mode = if profile == "release" { "production" } else { "development" };
  let env_path = album_root.join(format!(".env.{mode}"));
  let base = read_vite_key(&env_path, "VITE_BASE_URL")
    .unwrap_or_else(|| panic!("缺少 {} 中的 VITE_BASE_URL", env_path.display()));
  assert_absolute_http(&base);
  println!("cargo:rustc-env=VITE_BASE_URL={base}");
}

fn assert_absolute_http(base: &str) {
  if !(base.starts_with("http://") || base.starts_with("https://")) {
    panic!("VITE_BASE_URL 必须是 http/https 绝对地址，当前: {base}");
  }
}

/// 读取 Vite env 行：`KEY = value` / `KEY=value`，忽略注释与空行
fn read_vite_key(path: &std::path::Path, key: &str) -> Option<String> {
  let raw = std::fs::read_to_string(path).ok()?;
  for line in raw.lines() {
    let line = line.trim();
    if line.is_empty() || line.starts_with('#') {
      continue;
    }
    let Some((k, v)) = line.split_once('=') else {
      continue;
    };
    if k.trim() != key {
      continue;
    }
    let value = v.trim().trim_matches('"').trim_end_matches('/').to_string();
    if value.is_empty() {
      return None;
    }
    return Some(value);
  }
  None
}
