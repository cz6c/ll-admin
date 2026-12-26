# Monorepo 核心约定

## 工具链

- **包管理**：只用 `pnpm`（根目录 `preinstall` 已限制）；不要用 npm/yarn 安装依赖。
- **编排**：`turbo` 串联 `build`；包依赖构建顺序见 `pnpm-workspace.yaml`（`apps/*`、`packages/*`）。
- **提交**：Conventional Commits + `commitlint`（见根目录 **`commitlint.config.cjs`**）；可用根脚本 `cz`（cz-git）。

## 各 App 职责

| App | 包名 | 说明 |
|-----|------|------|
| admin | `@apps/admin` | Vue3 管理后台（纯 Web，Ant Design Vue + VXE Table） |
| album | `@apps/album` | 云相册备份助手（Vue + Tauri，Rust 在 `src-tauri/`） |
| server | `@apps/server` | NestJS API + TypeORM，本地默认 `http://127.0.0.1:6060` |
| uni | `@apps/uni` | 薪算狮 uni-app（H5 / 微信小程序） |
| posterH5 | `@apps/posterH5` | 运营向移动端海报轻改 H5 |
| docs | — | VitePress 开发文档（当前站点只覆盖 admin + server） |
| common | `@llcz/common` | 跨端纯 TS 工具库 |

- `@llcz/common` 当前被 **admin / server / album** 使用，**uni、posterH5 尚未接入**。
- uni 依赖 hoist：[`apps/uni/.npmrc`](../apps/uni/.npmrc) 需 `shamefully-hoist=true`。
- 各端自己的约定只写在该项目 `docs/`，不要把 album 的 Tauri 约定写进 admin。

## 常用脚本（根 `package.json`）

| 场景 | 命令 |
|------|------|
| 后端开发 | `pnpm dev:server` |
| 管理端 Web | `pnpm dev:admin` |
| 相册桌面端 | `pnpm dev:album` |
| 文档站 | `pnpm dev:docs` |
| uni-app H5 | `pnpm dev:uni` |
| uni-app 微信小程序 | `pnpm dev:uni:mp` |
| 海报 H5 | `pnpm dev:posterH5` |
| 构建 uni H5 / 小程序 | `pnpm build:uni:h5` / `pnpm build:uni:mp` |
| 全仓检查 | `pnpm check`（lint + typecheck + test） |

## 全仓检查注意

- 改 uni 后优先单独验证：`pnpm --filter @apps/uni lint` / `type-check`。
- `pnpm check` 递归所有包；uni 的 type-check 可能因 wot-ui 依赖类型报错、lint 有既有问题导致全仓失败 — 先定位是哪个 app，再决定是否单独处理 uni。

## 协作原则

- 改动限制在实际需求涉及的 app 或 package，避免无关重构。范围细则见 `.cursor/rules/c-change-scope.mdc`。
- 大需求按 app 分包讨论实现（server / admin / album / uni / posterH5 / docs / common）。
- 日期处理统一使用 **day.js**：涉及日期解析、日历计算、展示格式化、持久化时间字段时，不使用原生 `Date` 重新实现。
- 非日历语义场景（性能计时、traceId、cache-bust）可保留 `Date.now()`。
- 优先复用现有插件/公共工具（如 `@llcz/common`、app 内已有 util）；禁止重复造轮子实现同类能力。

## 规范索引

全仓与各端文档入口见 [README.md](README.md)。流程入口：`/c-bugfix`、`/c-dev`。
