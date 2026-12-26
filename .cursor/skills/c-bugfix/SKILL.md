---
name: c-bugfix
description: >-
  修缺陷：锁本次范围、定位根因、出方案、用户确认后改代码并验收。
  Use when the user invokes /c-bugfix, or explicitly asks to 修 bug / 修缺陷.
disable-model-invocation: true
---

# c-bugfix

范围硬约束：`.cursor/rules/c-change-scope.mdc`。项目规范见 [docs/README.md](../../../docs/README.md)。

## 步骤

1. 写清本次 Bug 边界（复现路径、期望结果）。缺复现或入口不明 → 先单选确认，选定前不改代码。
2. 判定触及的端：`apps/admin` / `apps/album` / `apps/server` / `apps/uni` / `apps/posterH5` / `packages/common`。读对应 `docs/`。Rust 只在 `apps/album/src-tauri`。
3. Grep / Read 定位根因；对照同模块兄弟实现。只改本 Bug 范围。
4. 默认只出方案：

```text
## 修复方案
- 改动文件：
- 做法：
- 不改：
```

5. 问：「是否按方案改代码？」确认后才 Edit。
6. 改完按触及端验收（命令不加 `--fix` 做第一手 lint）：
   - admin：定向 eslint + `pnpm --filter @apps/admin typecheck`
   - album 前端：定向 eslint + `pnpm --filter @apps/album typecheck`
   - album `src-tauri`：在 `apps/album/src-tauri` 跑 `cargo check`，须 0 warning
   - server：定向 eslint + `pnpm --filter @apps/server typecheck`；改表须同步 `init.sql`；migration 须用户同意
   - uni：`pnpm --filter @apps/uni lint` / `type-check`
   - posterH5：`pnpm --filter @apps/posterH5 typecheck`
   - common：`pnpm --filter @llcz/common typecheck`，改导出后先 `build`
7. 若改过业务源码，按 [docs/commentStandards.md](../../../docs/commentStandards.md) 自检清单核对并补齐缺注释。
8. 对照方案看 diff：越界则还原。报告已改文件、验证命令与结果、【范围外】。
9. 禁止自行 commit / push。

用户说「直接改」只能省略展示方案，不能省略范围关卡与确认。
