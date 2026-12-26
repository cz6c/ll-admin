# Album UI 约束（Ant Design Vue）

实现栈：**ant-design-vue 4**。工程与 invoke 见 [album.md](album.md)；主题见 `theme.scss`、`a-config-provider`。

**本文为 album 的 UI 硬约束权威**，不引用 `@apps/admin` 文档。

**CS 顶栏避让**：`html.cs-shell` 下，全屏浮层（预览 / Modal / Image）与贴顶反馈（message / notification / nprogress）须相对 `--cs-shell-bar-height` 下移或扣高，集中写在 `assets/style/antd.scss`；message/notification 的 inline `top` 由 `App.vue` 对齐。禁止抬 z-index 盖住 `ToolsBar`（窗口拖拽/关闭）。Web 预览下该高度为 0。

有争议时以官方为准：https://5x-ant-design.antgroup.com/docs/spec/values-cn

## 布局与模度

- 网格基数 **8**；常用间距 **8 / 16 / 24**。
- 禁止随意 13/15/18（现有 shortcut 除外）。
- 组件内部间距小于组件之间间距。

## 色彩 / 字体 / 图标 / 阴影

- 品牌色只来自 `theme.scss` / `utils/theme.ts`，禁止组件内写死 Hex。
- 功能色走 `--color-success|warning|error|info` 或 antd `type`/`status`。
- 默认字号跟 reset + antd（**14px**）；禁止页内另起字号阶梯。
- 图标用 **Iconify**，集固定 **`ant-design:`**。
- 卡片/面板默认轻或无阴影；禁止 glow 与多层装饰阴影。
- 暗黑：`theme.darkAlgorithm`，禁止半套暗黑岛。

## 反馈 API（强制）

统一入口：`import $feedback from "@/utils/feedback"`。

| 场景 | 必须用 | 禁止 |
|------|--------|------|
| 一次消费的成功/失败/警告/提示 | `$feedback.message.*` | 直调 antd `message` |
| 危险确认 | `$feedback.confirm` | 直调 `Modal.confirm` |
| 带输入确认 | `$feedback.confirmInput` | 页内自拼 Modal + Input |
| 全屏长等待 | `$feedback.loading` / `closeLoading` | 另起全局 loading 皮肤 |

业务弹窗用 `CcDialog`。`a-alert` 只作当前步骤说明，禁止用来展示一次操作成败。

## 明确禁止

- 散落魔法间距、页内私设品牌色、多套反馈皮肤。
- 业务页直调 antd `message` / `Modal.confirm`。
- 全屏预览盖住 CS 顶栏拖拽区。

## 改 UI 自检

1. 间距是否 8n，常用 8/16/24？
2. 色彩/字体/图标是否走 token？
3. 一次消费结果是否走 `$feedback`？
4. CS 浮层是否避开 `--cs-shell-bar-height`？
