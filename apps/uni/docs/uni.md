# Uni（uni-app + Vue 3 + Vite）

## 栈与别名

- **uni-app** + **Vue 3** + **TypeScript** + **Vite** + **UnoCSS** + **wot-ui**（`wd-*`）+ **Pinia**。
- 路径别名：`@/` → `src/`。
- 配置：`vite.config.ts`、`pages.config.ts`、`manifest.config.ts`、`uno.config.ts`；环境变量在 `env/`。

## 开发命令（monorepo 根目录）

| 场景 | 命令 |
|------|------|
| H5 | `pnpm dev:uni` |
| 微信小程序 | `pnpm dev:uni:mp` |
| 构建 H5 / 小程序 | `pnpm build:uni:h5` / `pnpm build:uni:mp` |
| Lint / 类型 | `pnpm --filter @apps/uni lint` / `type-check` |

## 目录

- `src/pages/` — 主包：薪资测算/核对、工作台、协议与隐私门禁
- `src/pages-sub/` — 分包：试驾打分、Wi-Fi、证件水印、食物嘌呤
- `src/components/`、`src/layouts/`、`src/tabbar/`
- `src/api/`、`src/http/`、`src/store/`、`src/composables/`
- `src/App.ku.vue` — 全局根组件

## 页面

| 包 | 路径 | 说明 |
|----|------|------|
| 主包 | `pages/salary/*` | 首页、测算、核对、年核对、历史、详情 |
| 主包 | `pages/workbench/workbench` | 工具入口，跳转分包 |
| 主包 | `pages/legal/*` | 隐私门禁、隐私政策、用户协议 |
| 分包 | `pages-sub/driveScore/*` | 试驾打分，对接 `/drive-score` |
| 分包 | `pages-sub/wifi/*` | 本地 Wi-Fi 工具 |
| 分包 | `pages-sub/id-watermark/`、`foodPurineInquiry/` | 本地工具 |

存量文件名 `verify-detail.vue`、`privacy-gate.vue` 不借机改名，见全仓 [fileNaming.md](../../../docs/fileNaming.md)。

## 生成文件（勿手改提交）

- `src/pages.json`、`src/manifest.json` 由 `scripts/create-base-files.js` + uni-pages 插件生成（见 `.gitignore`）。
- 改路由/页面配置：编辑页面内 **`definePage`** 或 `pages.config.ts`，不要直接改 `pages.json`。

## 路由与拦截

- 路由拦截（登录/白名单）：`src/router/interceptor.ts`。
- HTTP 拦截（token、错误）：`src/http/interceptor.ts`。
- Tabbar 配置：`src/tabbar/config.ts`。

## Vue / TypeScript

- **Composition API** + `<script setup lang="ts">`；SFC 顺序：script → template → style（可选）。
- 避免 `any`；类型用 `import type`；Pinia store 在 `src/store/`。
- 页面用宏 **`definePage`**（写在 script 最上方）。
- 平台差异用条件编译（`#ifdef H5` / `#ifdef MP-WEIXIN`）；API 用 `uni.xxx`。
- 页面生命周期：`onLoad`、`onShow`、`onReady`、`onHide`、`onUnload`。

## API / HTTP

- 封装：业务页优先 `src/http/http.ts`；另有 `alova.ts`、`vue-query.ts`（脚手架能力，新业务不要无故混用）。
- 接口：`src/api/**`。当前业务封装：`salary-slip.ts`、`salary-verify.ts`、`driveScore.ts`、`login.ts`。`foo.ts` / `foo-alova.ts` 是脚手架示例，不要当业务样板。
- 上传识别走 `uni.uploadFile`，multipart 字段名必须为 `file`，超时须大于服务端 LLM 超时。
- **后端现状**：`env/.env` 与 `env/.env.development` 的 `VITE_SERVER_BASEURL` 指向 `@apps/server`（本地 `http://127.0.0.1:6060`）。工资条、历史、试驾、微信登录已对接 Nest。
- 微信登录路径为 `/auth/wxLogin`（Nest 双路径兼容）。`login.ts` 里账号密码 `/auth/login`、`getCode` 的 `/user/getCode` 仍是脚手架路径，与 Nest `/login`、`/captchaImage` 不一致；改账号密码登录须先对齐，不要当已接通。
- `openapi-ts-request.config.ts` 仍指向 laf.run 测试 schema，不能当本仓接口事实源。
- 需登录的 C 端接口依赖 token；小程序主流程靠 `token` store 静默 `wxLogin`。`/salary-slip/*`、`/drive-score/*` 不在服务端白名单。
- `@llcz/common` 尚未接入；日期用 day.js。

## 日期与工具复用

- 日期解析、月份推导、展示格式化统一用 **day.js**；不要在业务代码里重复写原生 `Date` 计算逻辑。
- 优先复用已有工具（如 `src/utils/formatTime.ts`、`src/utils/payPeriod.ts`），不要在页面内再写同类 `formatTime`/月份计算函数。
- 仅在非日历语义场景（性能计时、随机后缀、请求去重时间戳）可保留 `Date.now()`。

## 样式

- 优先 **UnoCSS** 原子类；需自定义时用 `lang="scss"` + `scoped`，全局样式 `src/style/`。
- 750 设计稿：**N px → 2N rpx**（如 24px → `px-48rpx`），勿写 `px-24px`。
- **语义色禁止硬编码**：成功/警告/危险/主色须用 wot-ui CSS 变量（或 Uno 别名），勿写 Ant Design / 随意 hex。

| 用途 | CSS 变量 | Uno 原子类 |
|------|----------|------------|
| 主色 | `var(--wot-primary-6)` | `text-primary` / `bg-primary` |
| 成功文字 | `var(--wot-success-main)` | `text-success` |
| 成功浅底 / 浅边 | `--wot-success-surface` / `-particular` | — |
| 警告文字 | `var(--wot-warning-main)` | `text-warning` |
| 警告浅底 / 浅边 | `--wot-warning-surface` / `-particular` | — |
| 危险（删除等） | `var(--wot-danger-main)` | `text-danger` / `bg-danger` |

主色阶 `--wot-primary-1..10` 在 `src/style/index.scss` 覆盖；勿使用已废弃的 `--wot-color-theme`。组件 `type="success|warning|danger|primary"` 已走主题，业务自定义样式也应对齐上表。

## wot-ui（必须遵守）

easycom 已配置，**无需 import**。能用 wot-ui 必须用，禁止原生标签重复造轮子。

| 场景 | 禁止 | 使用 |
|------|------|------|
| 按钮 | `<button>` | `wd-button` |
| 表单 | cell 手写 | `wd-form` + `wd-form-item` |
| 输入 | `<input>` | `wd-input` |
| 列表 | 手写 flex | `wd-cell` + `wd-cell-group` |
| 弹层 | 手写遮罩 | `wd-popup` |
| 空态 | 手写文案 | `wd-empty` |
| 选择 | 原生 picker | `wd-picker` / `wd-select-picker` |

例外：`view`、`scroll-view`、`canvas`、`image` 等布局/平台能力；wot-ui 无对应能力的原生 API。

- 复杂表单标准写法：`wd-form` 绑 `:model` + `:schema`，提交前 **`formRef.validate()`**。
- 外观优先 props（`type`、`size`、`variant`）；布局用 UnoCSS；微调用 `custom-class`。

参考：`src/pages-sub/wifi/generate.vue`、`src/pages/salary/calc.vue`、`src/pages/salary/history.vue`。

## 注释约定

遵循全仓 [docs/commentStandards.md](../../../docs/commentStandards.md)。Uni 侧额外强调：

- **`src/composables/`**：跨页面复用的 Composable 文件头写 JSDoc（流程、依赖的 store/API、副作用）；导出函数说明入参含义与平台限制。
- **`src/store/`**：action 注释业务意图（如「写入本地历史，最多保留 50 条」），state 字段含义不显而易见的加行内注释。
- **`src/utils/`**（如 `salaryCalculator.ts`、`salarySlipFieldMap.ts`）：税率/基数/字段映射等**计算与映射规则**用块注释列出，勿只写变量名。
- **平台差异**（`#ifdef H5` / `#ifdef MP-WEIXIN`）：必须注释**为何分平台**（API 差异、权限、包体积、已知 bug），避免后人合并分支时误删。
- **表单与校验**（`wd-form` + `schema`）：非标准校验规则、与后端字段不一致的转换逻辑，注释业务原因。
- **页面 `.vue`**：复杂页面（如 `verify.vue`）在 `script` 顶部用简短块注释说明页面职责与主流程；模板里不写注释，逻辑放 script。
- **勿注释**：wot-ui 常规用法、UnoCSS 类名含义、`definePage` 路由元数据等自解释代码。

## 验收

只跑 uni filter：`pnpm --filter @apps/uni lint` / `type-check`。禁止无必要全仓 `pnpm check`。
