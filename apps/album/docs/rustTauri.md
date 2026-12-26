# Rust / Tauri（`@apps/album` src-tauri）

本规范只约束 `apps/album/src-tauri`。`@apps/admin` 无 Rust 代码。

## 模块

`src/lib.rs` 当前模块：

| 模块 | 职责 |
|------|------|
| `album` | 本地扫描、缩略图、重复项、播放、删除 |
| `icloud_sync` | iCloud 登录、目录、下载队列、云端资源 |
| `sync_common` | 同步共用：命名、限流、路径映射 |
| `sync_float` | 同步浮窗 |
| `license` | 机器码、激活/校验、本地 token |
| `app_settings` | 应用设置 |
| `api_base` | 后端基址 |
| `local_store` | 本地存储 |
| `diag` | 诊断日志导出 |
| `qzone_legacy` | 存量：识别已下载到 `QzoneSync` 的文件；完整同步已存档，非本次需求不要扩展 |

新命令在对应模块实现，并登记到 `lib.rs` 的 `invoke_handler`。自定义协议 `icloudimg` 给缩略图走原生加载，不经 IPC base64。

## 交付硬门禁（强制）

凡本次会话**新增或修改**了 `apps/album/src-tauri/**/*.rs`（含 `Cargo.toml` 影响编译时），**存在未处理的 `cargo` 警告则不得声称任务完成、不得结束回合**。

**改完必跑（至少其一，推荐顺序）：**

```bash
cd apps/album/src-tauri
cargo check
cargo test --lib
```

- **`cargo check` 输出含 `warning:`** → 必须在本回合内修掉，或加 **有理由的** `#[allow(...)]` + 注释说明为何不能删（禁止无注释批量 allow）。
- 改动集中在某模块时，可附加：`cargo test --lib <module_path>`（如 `icloud_sync`）。
- 用户明确要求或发版前：可再跑 `cargo clippy -- -D warnings`（视仓库是否已启用 clippy 为准）。

**自检清单（改完 Rust 后逐项打勾，未完成则继续改）：**

1. [ ] 已实跑 `cargo check`（或 `cargo test --lib`）且 **0 warnings**？
2. [ ] 新增代码无 `unused import` / `unused variable` / `dead_code`（除非测试专用且 `#[cfg(test)]`）？
3. [ ] 公开 API、复杂分支的注释已按 [docs/commentStandards.md](../../../docs/commentStandards.md) 补齐（若本次有改业务逻辑）？
4. [ ] 新/改 command 或协议处理是否避免堵 UI 主线程、无多余全局串行？（见下「线程与性能」）

## 线程与性能（强制 · 禁止堵 UI / 无谓降吞吐）

产品约定（2026-09）：**不要写会堵主线程或无谓拖慢运行的代码。**

### 本仓 command 标准写法（优先）

```rust
#[tauri::command]
pub async fn example(app: AppHandle, /* owned args */) -> Result<T, String> {
  tauri::async_runtime::spawn_blocking(move || {
    // HTTP / sidecar / SQLite / fs / keyring 等同步重活
    do_blocking_work(app)
  })
  .await
  .map_err(|e| format!("后台任务失败: {e}"))?
}
```

- **一律** `#[tauri::command]` + `pub async fn`；同步重活进 `spawn_blocking`（或等价 `tokio::task::spawn_blocking`）。
- **不要**再写 `#[tauri::command(async)]` + 同步 `fn`（虽仍是合法 v2 语法，本仓已统一弃用，避免两套风格）。
- 瞬时本地操作（取消令牌、开目录）可保留同步 `fn`，但不得含网络/sidecar/长 I/O。
- 自定义协议 handler：自行 `thread::spawn` / 后台任务，禁止在 UI 线程同步等 I/O。

### 分层（勿混）

| 层 | 职责 | 做法 |
|----|------|------|
| UI 响应 | 窗口不「未响应」 | 见上：`async fn` + `spawn_blocking` |
| 调用顺序 | 登录→验码→拉列表等业务先后 | **前端** `invoke` → Promise，需要顺序时 **`await` 串起来**；Rust **不要**再加一层「所有 command 全局排队」 |
| 共享状态 | 并发安全 | 仅对真实共享资源用 Mutex（如 sidecar **单飞锁**）；锁粒度保持「保护状态」，勿把无关工作塞进长临界区 |

### 禁止

- 同步 `#[tauri::command]` 内直接 sidecar 请求 / blocking HTTP / 长时间 `sleep` / 大目录扫描（会跑主线程，Windows 标「未响应」）。
- 在 `async fn` 里**直接**跑 blocking I/O 而不包 `spawn_blocking`（会堵 async runtime worker）。
- 为「怕乱序」在 Rust 侧人为全局串行所有 invoke（与 sidecar 单飞锁叠床架屋，拖垮吞吐）。
- 在持锁期间做可移出锁外的重活（拉完整 catalog、解码大图等）。

### 允许 / 推荐

- 前端 loading + 按钮 disable 表达「同一时刻只允许一次登录」等产品约束。
- 已有 sidecar 单飞、任务 worker `thread::spawn`、协议层后台拉图等模式继续沿用。
- 热点路径：限流、缓存、跳过重复请求；改完用实感或现有探活确认无回退到堵 UI。

### 与前端协作一句

命令对前端仍是 `invoke` → Promise；**顺序靠前端 await，互斥靠共享 Mutex，响应靠 async + spawn_blocking**——三者各管一层。前端封装见 [album.md](album.md)。

## 常见警告与处理

| 警告 | 处理 |
|------|------|
| `unused import` / `unused variable` | 删除或用 `_` 前缀；确需保留则注释 why |
| `dead_code` | 删除未用函数/类型；仅诊断/预留则 `#[cfg(test)]` 或删 |
| `unused_mut` | 去掉多余 `mut` |
| `private_interfaces` / 可见性 | 调整 `pub` 或缩小暴露面，勿为消警随意 `pub` |
| `must_use` / 未处理 `Result` | 显式处理或 `?` 传播，禁止无声丢弃 |

## 与 monorepo 的衔接

- Rust **模块/文件名** 用 `snake_case`（见 [docs/fileNaming.md](../../../docs/fileNaming.md) 例外条款）。
- 不要为消警告做无关重构；**最小 diff 修到 0 warning**。
- 全仓 `pnpm check` 不一定覆盖 Tauri；**改 src-tauri 后以上述 `cargo` 命令为准**。

## 接线提示

新命令链路：Rust command → `lib.rs` handler → 前端 `src/api` invoke → 页面。对照同模块已有 command，不要另起一套调用风格。
