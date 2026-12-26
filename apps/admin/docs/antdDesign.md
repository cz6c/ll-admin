# Ant Design 5.x 设计体系（@apps/admin）

实现栈：**ant-design-vue 4** ≈ Ant Design React **5.x**。列表数据区仍用 **VXE Table**。工程/路由/权限见 [admin.md](admin.md)；主题见 `theme.scss`、`a-config-provider`。

**本文为硬约束权威。** 桌面壳顶栏避让属于 `@apps/album`，见 `apps/album/docs/antdDesign.md`。

有争议时以官方为准：

| 类别 | 文档 |
|------|------|
| 价值观 | https://5x-ant-design.antgroup.com/docs/spec/values-cn |
| 布局 | https://5x-ant-design.antgroup.com/docs/spec/layout-cn |
| 色彩 / 字体 / 图标 / 暗黑 / 阴影 | 官网「全局样式」对应页（本文只收落地约束，不抄色板/字号表） |
| 亲密性～即时反应等原则 | 官网「设计原则」对应页 |

---

## 价值观（决策滤镜）

1. **自然**：符合既有认知；少打断、少强迫记忆。
2. **确定性**：克制、模块化、跨页一致；能复用 `FormView` / `ToolButtons` / `feedback` / `card-*` 就不新造。
3. **意义感**：服务任务目标；有结果就要有反馈；勿为装饰分散注意。
4. **生长性**：可发现，但不靠漫游引导掩盖烂信息架构。

5.0 方向：**更聚焦、去干扰、轻松感**——少多层阴影与装饰边框，用留白与字重分层。

---

## 布局与模度

- 网格基数 **8**；布局尺寸尽量 **8 的倍数**。
- 内容区按 **24 栅格**；Gutter 固定档（常用 8/16/24）。
- 左右布局：侧栏固定、主工作区伸缩；勿整页挤扁导航。
- 区块：Uno `card-panel` / `card-section` / `card-meta`；圆角 **8** / 内嵌 **6**。

---

## 全局样式（落地约束）

官方色板、完整字号阶梯、阴影层级表**不入库**。

### 色彩

- **克制**：色服务于信息、引导、反馈；业务页勿大面积装饰色。
- **品牌色**：唯一来源 `theme.scss` / `utils/theme.ts` → `--color-primary` + `a-config-provider`；禁止组件内另写死 Hex。
- **功能色**：`--color-success|warning|error|info`（或 `COLOR_*`）；antd 用 `type`/`status`，勿自造「差不多绿/红」。
- **中性色**：`--color-text*` / `--bg-color` / `--fill-color` / `--border-color` 等。
- **桥接**：可写 `--ant-color-*`（已与自有 token 绑定）；禁止依赖 cssinjs 哈希私有色。
- **例外**：ECharts、扫码白底、照片上实心白图标等可字面色，旁注 why。

### 字体

- 跟 `reset.scss` + antd（默认 **14px**）；禁止页内另起 `font-family` / 私设字号阶梯。
- 层次靠标题/正文层级或有限字重（400/500/600）。
- 金额列表：右对齐 + 同位小数。

### 图标

- **Iconify**，集固定 **`ant-design:`**；工具栏约 16–18、表格内约 14。
- 菜单 `meta.icon` 写 `ant-design:xxx`；禁止 `ep:` / `ri:`；勿以 `@ant-design/icons-vue` 为主路径。

### 阴影

- 卡片/面板默认轻或无阴影；抬升用 antd 浮层默认，勿手写多层 `box-shadow`。
- `card-shadow` 仅确需抬升；列表行/侧栏/Tags 不加装饰阴影；禁止 glow。

### 暗黑模式

- **全局强制暗黑**：`theme.darkAlgorithm`，只传 seed；中性盘交给算法；`--color-*` 与 dark map 对齐。
- **VXE**：`VxeUI.setTheme("dark")` + `vxeThemeBridge.scss`；禁止半套暗黑岛或嵌套第二套 ConfigProvider。
- 禁止手调偏亮字色 alpha 覆盖算法中性盘。

---

## 原则硬约束（摘要）

下列数字与禁令不可违反。

### 亲密性（间距档）

| 档位 | 值 | 用途 |
|------|-----|------|
| 小 | **8px** | 图标↔文案、标签↔控件、组内紧邻 |
| 中 | **16px** | 同组表单项、工具栏↔表格、卡片内区块 |
| 大 | **24px** | 页边、查询区↔列表、卡片↔卡片 |

- 纵向尽量 `y = 8 + 8n`；Uno `gap-8px` / `16` / `24`；**禁止**随意 13/15/18（现有 shortcut 如 `py-14px` 除外）。
- 组件内部间距 < 组件之间间距。

### 对齐 / 对比 / 重复

- 文案左对齐单一起点；表单标签冒号对齐优先；金额同列右对齐、小数位一致。
- 一操作区通常一个 `type="primary"`；慎重决策勿用主色诱导；状态靠 Tag/字典色与明显 hover。
- 列表固定 **VXE + SearchForm + ToolButtons**；禁止同功能换反馈皮肤。

### 直截了当 / 足不出户 / 简化 / 邀请 / 过渡

- 优先抽屉/弹窗/行内；勿仅为单字段整页跳（既有详情路由除外）。
- 能本页解决勿跳页；删除可撤销优先 Message「撤销」；不可撤销用 `Popconfirm` / 明确确认。
- 高频操作常驻 ToolButtons；次要可 hover；扩大热区优于盲目加大按钮。
- 邀请补示能，漫游引导不是烂交互创可贴。
- 过渡解释变化：用 `--ease-out`、`--dur-*`；尊重 `prefers-reduced-motion`；禁止侧栏/Tags/大表无意义动效。

### 即时反应 · 反馈 API（强制）

统一入口：`import $feedback from "@/utils/feedback"`。

| 场景 | 必须用 | 禁止 |
|------|--------|------|
| 一次消费的成功/失败/警告/提示 | `$feedback.message.*` | 直调 antd `message`；用 sticky `a-alert` / `errorMsg` 粘住结果 |
| 危险/不可轻易撤销确认 | `$feedback.confirm` | 直调 `Modal.confirm` |
| 带输入确认 | `$feedback.confirmInput` | 页内自拼 Modal + Input |
| 全屏长等待 | `$feedback.loading` / `closeLoading` | 另起全局 loading 皮肤 |

`$feedback.confirm` 可选：`title` / `okText` / `cancelText` / `okType` / `cooldownMs`。确定 resolve、取消 reject。

`a-alert` **仅**作当前步骤上下文说明（登录 checklist、风险旁注、媒体区内嵌失败态等）；**禁止**展示一次操作成败。

进度：按钮 / 表格 / 整页 loading 按量级选用。

---

## 明确禁止

- 散落魔法间距、页内私设品牌色、多套反馈皮肤。
- 业务页直调 antd `message` / `Modal.confirm`（须走 `$feedback`）。
- 用 sticky `a-alert` / `errorMsg` 展示一次消费的操作结果。
- 用 MasterGo 逐像素标注覆盖 antd 组件默认尺寸。
- 滥用 Modal 确认、整页跳转完成本可页内完成的事。
- 用本文否定 VXE 既有约束。

---

## 改 UI 自检

1. 价值观：克制、可复用、服务任务？
2. 模度：8n？常用 8/16/24？
3. 色彩/字体/图标/阴影走 token，无魔法值与多层阴影？
4. 亲密性 / 对齐 / 对比 / 重复成立？
5. 一次消费结果用 `$feedback.message`、确认用 `$feedback.confirm`？
6. 能否足不出户？工具按重要性可见？有邀请与即时反馈？
7. 过渡解释变化、尊重 reduced-motion？
8. 仍符合 [admin.md](admin.md) 列表页模式？
