# iCloud Sync Sidecar（维护者）

Python 瘦 sidecar：`auth` / `catalog` / `download` / `preview_probe`，stdin/stdout 行式 JSON。  
**终端用户不安装 Python**；发布包使用 PyInstaller 捆绑 exe，随 Tauri 安装包分发。

| 模块 | 职责 |
|------|------|
| `agent.py` | 命令路由、认证态、catalog/download/preview_probe 编排 |
| `icloudAuth.py` | pyicloud_ipd 登录 / 2FA / session（icloudpd 同源） |
| `ipdPhotos.py` | PhotoAsset 分类与 `photo.download(session, url)`（icloudpd v1.32.3 对齐） |
| `protocol.py` | line-JSON 事件与错误码 |

### catalog 与 Hidden 相册

| 命令字段 | 说明 |
|----------|------|
| `view` | `library` 或 `recents` |
| `include_hidden` | 可选 bool；**仅 `view=library` 生效**。为 true 时在 library 枚举后追加 Hidden 智能相册 |
| `items[].catalog_scope` | `library`（默认）或 `hidden` |

Hidden 与 library 在 CloudKit 为**互斥查询**，sidecar 双枚举、单次 `done` 返回合并列表；Rust 侧一次 diff。  
**不是** Shared Albums（共享相册）。

Mock：`ICLOUD_SYNC_MOCK=1` 时 `include_hidden=true` 会在 `MOCK_CATALOG_ITEMS` 上追加 `MOCK_HIDDEN_CATALOG_ITEMS`（如 `H1`）。

## 开发（源码调试）

依赖 **icloudpd v1.32.3** 的 vendored `pyicloud_ipd`（见 `vendor/icloud_photos_downloader-1.32.3/src`）。`build.ps1` 会在缺失时自动下载官方 zip 解压。

```powershell
cd apps/admin/sidecar/icloudSync
py -3 -m venv .venv
.\.venv\Scripts\pip install -r requirements.txt
$env:ICLOUD_SYNC_MOCK = "1"
py -3 agent.py
```

Rust 在 **开发模式** 可通过环境变量跳过捆绑 exe，直接跑源码 agent：

```powershell
# 在 apps/admin 或 Tauri 启动 shell 中设置（路径按本机调整）
$env:ICLOUD_SYNC_AGENT_CMD = "py -3 E:\path\to\apps\admin\sidecar\icloudSync\agent.py"
pnpm run cs:dev
```

`ICLOUD_SYNC_AGENT_CMD` 为完整命令行（含解释器 + 脚本路径）；未设置时 Rust 通过 `app.path().resolve("resources/icloud-sync-agent/icloud-sync-agent.exe", BaseDirectory::Resource)` 定位捆绑 onedir 入口（与 `tauri.conf.json > bundle.resources` 路径一致）。

## 构建 sidecar（发布前必跑）

从 `apps/admin`：

```powershell
pnpm run cs:sidecar-build
```

或直接：

```powershell
cd apps/admin/sidecar/icloudSync
.\build.ps1
```

产物：

| 阶段 | 路径 |
|------|------|
| PyInstaller 输出 | `sidecar/icloudSync/dist/icloud-sync-agent/`（onedir） |
| Tauri 资源（复制目标） | `src-tauri/resources/icloud-sync-agent/` |

`pnpm run cs:build` 会自动先跑 `cs:sidecar-build` 再 `tauri build`，结束后跑 Defender 扫描；也可单独执行 `cs:sidecar-build` 做 sidecar 迭代。  
`resources/icloud-sync-agent/` 已加入 `src-tauri/.gitignore`，勿提交大体积二进制。

首次构建会自动创建 `.venv` 并安装 `requirements.txt` + PyInstaller。

构建后冒烟：

```powershell
'{"cmd":"version"}' | .\..\..\src-tauri\resources\icloud-sync-agent\icloud-sync-agent.exe
# 期望: {"type":"version","protocol":1,"agent":"0.1.0"}
```

## 运行测试

`pytest` 仅用于开发测试，不放入生产依赖清单。

```powershell
cd apps/admin/sidecar/icloudSync
py -3 -m pip install --user pytest
py -3 -m pytest tests/ -v
```

**Git：** `__pycache__`、`.pytest_cache`、`vendor/icloud_photos_downloader-*`（构建时由 `build.ps1` 下载）、`spike/` 等已写入 `.gitignore`，勿提交。

## 手测：在线预览探针（`preview_probe`）

用于验证能否按 `size` 拉衍生或 ORIGINAL。`thumb` / `medium` 仍不回落原片；`original` 供灯箱按需预览。需已有 Apple 登录 session（与 CS 同步同一 `session_dir`）。

```powershell
cd apps/admin/sidecar/icloudSync
# 勿设 ICLOUD_SYNC_MOCK；先 auth / auth_probe（或复用 CS 已写好的 session）
# 1) catalog 取几个 asset_id（图 / Live / 视频各至少 1）
# 2) 探针（可选 dest_path 落盘对比体积）
'{"cmd":"preview_probe","apple_id":"<id>","session_dir":"<path>","asset_id":"<id>","size":"thumb","dest_path":"E:/tmp/probe_thumb.jpg"}' | py -3 agent.py
'{"cmd":"preview_probe","apple_id":"<id>","session_dir":"<path>","asset_id":"<id>","size":"medium"}' | py -3 agent.py
'{"cmd":"preview_probe","apple_id":"<id>","session_dir":"<path>","asset_id":"<id>","size":"original","dest_path":"E:/tmp/probe_original.bin"}' | py -3 agent.py
```

成功 `done` 含 `content_type`、`byte_length`；缺对应版本为 `preview_size_missing`。`thumb` / `medium` **不会**回落 ORIGINAL。体积门禁：`thumb` ≤ 2MiB，`medium` ≤ 8MiB，`original` ≤ 512MiB → `preview_too_large`。

## Spike / 设计文档

| 项 | 位置 |
|----|------|
| 设计 | [`docs/superpowers/specs/2026-08-21-admin-cs-icloud-sync-design.md`](../../../docs/superpowers/specs/2026-08-21-admin-cs-icloud-sync-design.md) |
| Spike 结论 | [`docs/superpowers/specs/2026-08-21-icloud-sync-spike-notes.md`](../../../docs/superpowers/specs/2026-08-21-icloud-sync-spike-notes.md) |
