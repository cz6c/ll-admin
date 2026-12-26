# @llcz/common

## 角色

- 纯 TS **工具库**，发布为 dual package（`main`/`module`/`types` 指向 `dist/`）。
- 消费者：**admin、server、album**；**uni、posterH5 尚未接入**。album 主要用 `dateUtil` / `formatToDatetime`。
- **禁止**引入 Vue、Nest、DOM 或任意 UI 框架。

## 当前导出

从 `packages/common/src/index.ts` 统一导出：

- `is` — 类型判断（如 `isArray`）
- `dateUtil` — 日期工具
- `tree` — 树形数据处理
- `uuid` — UUID 生成
- `qs` — querystring
- `format` — 格式化

## 开发流程

- 源码在 `packages/common/src/`；新工具在子文件实现并在 `index.ts` 导出。
- 构建：`pnpm --filter @llcz/common build`（Rollup）；改代码后各 app workspace 联调。admin / server 的 `setup:*` 会先编 common。
- 保持函数纯、可 tree-shake；类型完整，避免 `any`。
- 本包 `release` 走 npm 发版；日常仓库内开发不要用 npm/yarn 装依赖。

## 验收

`pnpm --filter @llcz/common typecheck`；改导出后先 build，再确认 admin / server / album 的引用仍能解析。
