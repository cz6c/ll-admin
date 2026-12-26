# Admin（Vue 3 + Vite）

## UI 设计体系

- 布局、间距、主次对比、去干扰等视觉硬约束见 [antdDesign.md](antdDesign.md)（Ant Design **5.x**；实现为 ant-design-vue 4）。
- 改页面样式 / 新区块前先对照该文档的间距档位与主按钮约定。
- **轻提示与确认框**：一律 `$feedback`（`@/utils/feedback`）；细则见 [antdDesign.md](antdDesign.md) 反馈 API，禁止页内直调 antd `message` / `Modal.confirm`。

## 栈与别名

- **Vue 3** + **Vite** + **Pinia** + **Vue Router** + **Ant Design Vue** + **VXE Table**；样式可用 **UnoCSS**、SCSS（全局主题见 `vite.config` 中 `additionalData`）。
- 路径别名：`@/` → `src/`，`#/` → `types/`（API 类型、全局声明）。
- 本应用为纯 Web；开发 `pnpm dev:admin`。桌面相册在 `@apps/album`，不要在本应用加 `src-tauri`。
- 环境：`.env.development` / `.env.production`；勿提交密钥。

## API 层

- HTTP 封装：`src/utils/request`（默认导出 `$http`）。
- 接口函数放在 `src/api/**`，返回 **`$http.request<Req, Res>({ url, method, params/data })`**，类型从 `#/api/**` 或 `types/api/**/*.d.ts` 引入。
- 当前 API 分组：`src/api/system/*`（含 `license.ts`）、`src/api/monitor/*`、`src/api/public`。
- 新增后端接口后，优先生成类型，再手写薄封装；url 与 server 路径一致（如 `/system/user/list`、`/license/admin/list`）。
- 查询用 GET，写操作用 POST，与 server 约定一致。

## 状态与路由

- Pinia store：`src/store/modules/`（如 `auth`、`permission`、`tagsView`）；登录与 token 与 `@/utils/auth` 配合。
- 动态路由：`store/modules/permission.ts` 与 `router/guard.ts` 联动；勿绕开守卫硬编码跳转。
- 本地补路由：`router/local.ts`（系统监控等非业务权限树）与 `getRouters` 按 path 去重合并；不要把监控页再写进 `sys_menu` 种子来「补菜单」。
- 静态页：`router/staticRoutes.ts`（登录、404 等）。

## 权限

- 按钮级权限：**`v-auth`** 指令 + `hasPermission`（`directives/modules/permission.ts`）。
- 权限码来自当前路由 `meta.perms`；超级管理员 `userId === 1` 跳过校验。
- 列表操作栏用 `ToolButtons`，内部已配合 `hasPermission`。
- 权限码不明时先问用户，禁止臆造或从邻页抄码。

## 列表页模式

- **VXE Table** + **`FormView/SearchForm`** 查询表单 + **`ToolButtons`** 操作栏。
- 响应式布局可用 **`Grid`** / **`GridItem`**；字典展示用 **`DictTag`**；富文本用 **`WangEditor`**。
- 标准样板：`src/views/system/user/index.vue`。编辑弹窗：列表内 `components/Edit*Form.vue` + **`CcDialog`**。

## Vue 组件

- 优先 **Composition API**（`<script setup>`），与现有页面风格一致。

### 组件全局注册（强制）

- **`src/components/**/*.vue`**：在 `registerCcComponents.ts` **全局注册**，模板统一 **`Cc` + 组件名**（如 `Image/index.vue` → `<CcImage>`）；文件名勿再叠 `Base`/`Cs` 等冗余层。
- **`defineOptions({ name })`**：与全局标签一致写 **`Cc` + 目录名**（如 `CcImage`），禁止 `Image`/`Dialog` 等 HTML·SVG 保留名（`vue/no-reserved-component-names`）。
- 模板 / TSX 中直接使用 `<CcXxx>`，**禁止** `import Xxx from "@/components/.../*.vue"`（组件注册）。
- **类型 / 常量**：仍可从 `@/components/**/type`、`*.d.ts`、`ToolButton.vue` 等 **仅类型或 TS 导出** 路径 `import type`；Cc 组件 TS 类型见 `types/ccComponents.d.ts`。
- **允许手写 import 的例外**：`<script lang="tsx">` 内 JSX、**`.ts` 非 SFC** 里 `h()` / `resolveComponent`（如 `useRenderIcon` 引 `IconifyIcon`、表格 slot 内 `<CcDictTag />`）。
- **`registerGlobComp`**：Cc 业务组件 + VXE / Tippy / Cropper；**antd / VueUse** 仍由 `unplugin-vue-components` resolver 按需解析。
- 新增 Cc 组件时同步更新 `registerCcComponents.ts` 与 `types/ccComponents.d.ts`。
- antd 组件类型见 gitignore 的 `types/components.d.ts`（dev/build 自动生成）。
- **业务弹窗**：页面/列表编辑、详情须用 **`CcDialog`**（`src/components/Dialog`），禁止直接写 `<a-modal>`；静态确认仍走 `$feedback.confirm`。

### 组件设计

- **单一职责**。一个组件只负责一个功能或一块 UI。不要在同一个组件里同时取数、展示、编辑。单文件超过 **300** 行时，拆子组件，或把逻辑抽到 composable。
- **高内聚、低耦合**。内部逻辑只服务这一职责，不绑死某一个页面的实现细节。输入用 **Props**，结果用 **Events**。禁止改父组件状态，禁止直接操作全局 DOM。组件职责内的请求、loading、成功/失败提示在内部完成；禁止把待提交数据 `emit` 给页面去请求，再用 `ref` 把结果塞回来。页面只在要刷新自己持有的数据时接收完成事件。
- **开放封闭**。对扩展开放，对修改封闭。用 Props 和 Slots 留扩展点，调用方不改组件源码就能换展示或补操作。
- 图表用 ECharts（见 `views/charts`）。
- **业务图片统一 `CcImage`**（源码 `src/components/Image`）：头像、列表/上传缩略图等**内容图**必须走该组件（加载占位 `imgLoading`、失败 `imgError`、可选 PreviewGroup）。禁止业务页再手写一套 `<img>` / `a-image` 的 loading·fallback 逻辑。
  - **允许例外**（勿硬套）：品牌 Logo、404 等装饰静态图、扫码二维码 data URL、裁剪器实时预览。
- **样式优先 UnoCSS**（原子类 / shortcuts）；仅 `:deep`、复杂伪类或难表达布局保留少量 scoped SCSS。
- **卡片圆角 / 间距档 / `$feedback` 数字与禁令**只维护在 [antdDesign.md](antdDesign.md)。
- **逻辑复用优先**：优先现有 utils、composables、插件；禁止重复造轮子。新 util 前先搜本仓已有实现。

## 共享库

- 可从 **`@llcz/common`** 引入纯工具（如 `isArray` / `dateUtil` / `formatToDate` / `formatToDatetime` 等）；勿在 common 中引入 Vue/UI。

## 注释约定

遵循全仓 [docs/commentStandards.md](../../../docs/commentStandards.md)。Admin 侧额外强调：

- **`src/api/**`**：接口函数 JSDoc 写清业务语义与特殊参数（分页字段名、导出格式）；url 与 server 一致，差异处注释原因。
- **`src/store/modules/`**：permission、auth 等核心模块的 action 注释**状态变更意图**（如「清空 tagsView 再注入动态路由」），避免误改守卫链路。
- **列表页**（VXE Table + SearchForm）：查询条件与后端 DTO 的映射、默认排序/分页、导出列与权限码，在 `setup` 或 composable 顶部用块注释说明。
- **权限**：`v-auth` 旁非显而易见的权限码、超级管理员例外逻辑，注释对应菜单/按钮的业务含义。
- **动态路由**：`permission.ts` / `router/guard.ts` 中绕开常规流程的分支（白名单、外链、404 回退）必须注释「为什么」。
- **复杂组件**（`FormView`、`ToolButtons`、图表页）：props 默认值或 hack（如表格高度、resize 监听）注释平台/布局原因。
- **勿注释**：Ant Design Vue / VXE 常规用法、已有类型的 API 入参字段名复述。

## 样板路径

| 场景 | 对照 |
|------|------|
| 标准列表 | `src/views/system/user/` |
| 编辑弹窗 | 同目录 `components/Edit*Form.vue` + `CcDialog` |
| HTTP API | `src/api/**` + `#/api/**` |
| 授权管理列表 | `src/views/system/license/` |
| 本地监控路由 | `src/router/local.ts` |

## 验收

定向 eslint（不加 `--fix`）+ `pnpm --filter @apps/admin typecheck`。
