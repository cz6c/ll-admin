# posterH5（Vue3 + Vant + UnoCSS）

运营向移动端海报轻改。画布用 Fabric；底图擦除在端上跑 MI-GAN（ONNX）；抽字走服务端 VLM。

## 栈

- **Vue 3** + **Vite** + **TypeScript** + **Pinia** + **Vue Router** + **Vant 4** + **Fabric 5** + **UnoCSS** + **axios**。
- 路径别名：`@/` → `src/`。
- 配置：`vite.config.ts`、`uno.config.ts`；样式入口 `src/styles/`。
- **不换** wot-ui；组件继续用 Vant。移动端交互/样式习惯可对照 [apps/uni/docs/uni.md](../../uni/docs/uni.md)（触控、安全区、少硬编码色）。
- 开发：根目录 `pnpm dev:posterH5`，默认端口 **5175**。验收：`pnpm --filter @apps/posterH5 typecheck`（本包 `lint` 即 typecheck）。
- 首次或模型缺失：`pnpm --filter @apps/posterH5 fetch:migan`。可用 `VITE_MIGAN_MODEL_URL` 覆盖默认 `public/models/migan-pipeline-v2.onnx`。

## 环境与请求

- 开发：`.env.development` 中 `VITE_BASE_URL=/api`，Vite 把 `/api` 代理到 `VITE_PROXY_TARGET`（默认 `http://localhost:6060`）并去掉 `/api` 前缀。
- 生产：`.env.production` 直连后端域名，不依赖同源代理。
- HTTP：`src/utils/http.ts`。响应 `{ code, msg, data }`；自动带 Bearer；401 清登录态并跳转登录。
- 轻提示用 Vant `showToast`，集中在 http 封装，业务页不要再平行造一套请求错误提示。

## 路由与登录

- **hash 路由**（`createWebHashHistory`），便于静态部署和微信内打开。
- 路由：`/login`（公开）、`/home`（我的设计）、`/editor`（轻改）。`/` 重定向 `/home`。
- 未登录进业务页跳转登录；已登录再进登录页回 home。token 在 `src/stores/auth.ts` + `src/utils/authToken.ts`。
- 标题用路由 `meta.title` / `document.title`。

| 能力 | 前端 | 后端 |
|------|------|------|
| 登录 / 注册 / 验证码 | `src/api/auth.ts` | `POST /login`、`POST /register`、`GET /captchaImage` |
| 设计稿 | `src/api/posterDesign.ts` | `/posterDesign/*`（需登录） |
| 智能抽字 | `src/api/posterEdit.ts` | `POST /posterEdit/extractText`（白名单） |

## 样式与图标

- 优先 **UnoCSS** 原子类；复杂布局保留 `scoped` scss。
- 图标统一 **Iconify carbon**（`i-carbon-*`），与 uni 同源；**禁止**再引入 `van-icon` 补齐缺失图标。
- 动态绑定的图标 class 必须写入 `uno.config.ts` 的 `safelist`。
- 语义色优先跟 Vant CSS 变量（如 `var(--van-primary-color)` / Uno `text-primary`），避免随意 hex 散落。

## 导航与页面壳

- **禁止**自绘页面级返回 / 关闭 / 顶栏返回（含 `van-nav-bar` 左箭头、自定义 ←、`router.back` 入口按钮）。
- 页面跳转后退交给**浏览器 / 微信内置浏览器**自带导航；应用内只做业务跳转（如列表进详情、`router.push`）。
- **允许**：编辑器内工具态退出（如裁剪栏「完成」、sheet 关闭、底栏回主栏）——这是功能态，不是页面路由返回。
- **禁止**再加整页标题栏仅用于展示标题 + 返回；标题用 `document.title` / 路由 `meta.title` 即可。

## 目录

- `src/views/login/`、`src/views/home/`、`src/views/editor/index.vue`
- `src/views/editor/index.vue` — 编排入口（业务/画布），勿堆大块 UI
- `src/views/editor/components/` — 按域：`EditorTopOps` / `EditorStage` / `EditorFooter`
  - `bars/` — 底栏层（主栏、列表、对象栏、擦除、裁剪）
  - `sheets/` — 弹层（背景、文字样式等）
  - `shared/` — 可复用面板（色板、图层、微调…）
- `src/views/editor/composables/useEditorFooter.ts` — footer/sheet 栈
- `src/composables/usePosterCanvas.ts` — 画布
- `src/utils/miganInpaint.ts`、`miganModel.ts` — 端上擦除与模型加载
- `src/api/`、`src/stores/`、`src/router/`

## Vue / 注释

- Composition API + `<script setup lang="ts">`；注释门禁见 [docs/commentStandards.md](../../../docs/commentStandards.md)。
- 日期相关用 **day.js**（与全仓一致）。
- 编辑器多步骤流程在页面或 composable 顶部写职责与主流程；OCR/VLM 错误文案映射写清 why。

## 样板

| 场景 | 对照 |
|------|------|
| 登录 | `src/views/login/index.vue` |
| 设计列表 | `src/views/home/index.vue` |
| 编辑器编排 | `src/views/editor/index.vue` |
| API 薄封装 | `src/api/posterDesign.ts`、`src/api/posterEdit.ts` |
