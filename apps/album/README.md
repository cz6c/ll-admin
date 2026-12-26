# @apps/album

云相册备份助手：Vue 前端 + Tauri 桌面壳。与 `@apps/admin` 分开维护；本应用不含后台动态菜单。

项目规范见 [docs/README.md](docs/README.md)。

## 开发

在仓库根目录：

```bash
pnpm install
pnpm --filter @llcz/common build
pnpm dev:album
```

仅预览前端：在 `apps/album` 执行 `pnpm dev`。正式扫描、同步、授权走 Tauri。

## 桌面端首次环境（Windows）

`cs:dev` / `cs:build` 需要 Node.js + pnpm 之外的工具链：

| 依赖 | 用途 | 安装方式 |
|------|------|----------|
| **Rust**（cargo / rustc） | Tauri 编译 | `winget install Rustlang.Rustup` 或 [rustup.rs](https://rustup.rs/) |
| **Visual Studio Build Tools**（含 **C++** 工作负载） | MSVC 链接器 | `winget install Microsoft.VisualStudio.2022.BuildTools`，勾选「使用 C++ 的桌面开发」 |
| **Python 3.11+** | 构建 iCloud sidecar | `winget install Python.Python.3.12` |

在 `apps/album`：

```bash
pnpm --filter @llcz/common build
pnpm run cs:sidecar-build
pnpm run cs:dev
```

- 安装 Rust / Python 后需重启终端，确保 `cargo`、`python` 在 PATH 中。
- `src-tauri/resources/icloud-sync-agent/` 不入库，克隆后需执行一次 `cs:sidecar-build`。
- 授权激活依赖后端时，另开终端执行 `pnpm dev:server`。
- sidecar 细节见 [`sidecar/icloudSync/README.md`](./sidecar/icloudSync/README.md)。

## 打包

```bash
pnpm --filter @apps/album cs:build
```

会先升版本、构建 sidecar、拉取 ffmpeg，再 `tauri build`。
