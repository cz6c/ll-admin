# Album（云相册备份助手）

`@apps/album` 是独立桌面应用：浏览器可预览前端，正式能力走 Tauri。Rust 壳在 `src-tauri/`，规范见 [rustTauri.md](rustTauri.md)。

## 栈与别名

- **Vue 3** + **Vite** + **Pinia** + **Vue Router** + **Ant Design Vue** + **VXE Table** + **UnoCSS** / SCSS。
- 桌面：**Tauri 2**；前端通过 `invoke` 调 Rust，不走 admin 的 `$http` 后台菜单体系。
- 路径别名：`@/` → `src/`，`#/` → `types/`。
- 开发：根目录 `pnpm dev:album`（即 `pnpm --filter @apps/album cs:dev`）；仅前端预览可用包内 `pnpm dev`。
- 打包：`pnpm --filter @apps/album cs:build`（含 sidecar / ffmpeg）。
- 仅构建 sidecar：`pnpm --filter @apps/album cs:sidecar-build`；ffmpeg：`cs:ffmpeg-fetch`。
- 环境变量勿提交密钥。开发端口 **9597**（与 admin 9596 错开）。路由历史为 **hash**（`VITE_ROUTER_HISTORY`）。
- 授权 HTTP 由 Rust `api_base` 读取 `VITE_BASE_URL`（开发为 `http://localhost:6060`），不走 WebView `fetch`。

## 目录

- `src/views/album/` — 本地相册浏览（图库 / 文件双模式）
- `src/views/album/icloudSync/` — iCloud 下载 / 同步
- `src/views/album/cloudSync/` — 同步状态展示与删除
- `src/views/album/erase/` — 灯箱擦除（MI-GAN / ONNX）
- `src/views/album/restore/` — 高清修复（模型缓存 + worker）
- `src/views/album/workers/` — 推理 worker
- `src/views/license/` — 授权激活
- `src/views/syncFloat/` — 同步浮窗
- `src/api/` — Tauri `invoke` 薄封装（`album.ts`、`icloudSync.ts`、`license.ts`、`appSettings.ts`、`diag.ts`）
- `src/router/index.ts` + `src/router/album.ts` — 静态路由
- `src/layout/album.vue` — 壳布局
- `src-tauri/` — Rust 命令、扫描、同步、协议；模块见 `src-tauri/src/lib.rs`
- `sidecar/icloudSync/` — iCloud sidecar，说明见该目录 README

## 路由

| path | 页面 |
|------|------|
| `/license/activate` | 激活 |
| `/album/icloud` | iCloud 主页（默认首页） |
| `/album/gallery` | 浏览照片 |
| `/sync-float` | 同步进度浮窗 |

`/` 重定向到 `/album/icloud`。需授权页带 `meta.requiresLicense`。

## API / invoke

- 业务命令封装在 `src/api/**`，内部用 `@/utils/diag` 的 `invokeLogged`（或等价 invoke）。
- 页面不直接散落 `invoke("...")`；新增命令先对照同文件已有封装。
- 用户可见错误走 `@/utils/userError`，不要把 sidecar / 协议原始异常直接弹给用户。
- 调用顺序由前端 `await` 串起来，见 [rustTauri.md](rustTauri.md)。

## 路由与授权

- 静态路由，无 admin 动态菜单 / `v-auth`。
- `meta.requiresLicense` 的页面须过授权；守卫在 `src/router/guard.ts`。
- CS 环境探测：`src/utils/tauri.ts` 的 `isTauri()`。

## Vue 组件

- Composition API（`<script setup>`）。
- `src/components/**` 经 `registerCcComponents.ts` 全局注册，模板用 **`Cc` + 目录名**（如 `CcImage`、`CcDialog`、`CcToolsBar`）。
- 业务弹窗用 **`CcDialog`**，禁止直接写 `<a-modal>`；静态确认走 `$feedback.confirm`。
- 内容图走 **`CcImage`**；协议缩略图（`icloudimg`）可先改 src，展示仍交给 `CcImage`（如 `ProtocolLazyThumb`）。
- 日期格式化优先 `@llcz/common` 的 `dateUtil` / `formatToDatetime`。
- 轻提示与确认框一律 `$feedback`（`@/utils/feedback`），细则见 [antdDesign.md](antdDesign.md)。
- 样式优先 UnoCSS；CS 全屏层须避开 `--cs-shell-bar-height`。

## 注释

遵循全仓 [docs/commentStandards.md](../../../docs/commentStandards.md)。Album 侧额外强调：

- `src/api/**`：命令名、关键参数、与 Rust 返回结构的对应关系。
- invoke / 平台差异（Web 预览 vs CS）：注释为何分支。
- 扫描、同步、转码等长流程：页面或 composable 顶部写职责与主流程。

## 样板

| 场景 | 对照 |
|------|------|
| 本地图库 | `src/views/album/index.vue` |
| iCloud 同步 | `src/views/album/icloudSync/index.vue` |
| 灯箱 | `src/views/album/components/MediaViewer.vue` |
| invoke 封装 | `src/api/album.ts`、`src/api/icloudSync.ts` |
| Rust 命令 | `src-tauri/src/lib.rs` 与同模块已有 command |
| 同步流程说明 | `src/views/album/icloudSync/cloudSyncFlow.md` |

## 验收

- 前端：定向 eslint（不加 `--fix`）+ `pnpm --filter @apps/album typecheck`
- 改了 `src-tauri`：在 `apps/album/src-tauri` 跑 `cargo check`，须 0 warning
