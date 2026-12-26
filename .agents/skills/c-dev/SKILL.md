---
name: c-dev
description: >-
  做需求：锁本次范围、读项目规范、出方案、用户确认后改代码并验收。
  Use when the user invokes /c-dev, or explicitly asks to 做需求 / 新功能 / 改页面.
disable-model-invocation: true
---

# c-dev

范围硬约束：`.cursor/rules/c-change-scope.mdc`。项目规范见 [docs/README.md](../../../docs/README.md)。

## 步骤

1. 写清本次需求边界（1～3 条）。产品/原型混写时先拆改动点：前端 / server / Tauri / 联调 / 非本次。
2. 端、入口、共享影响、是否动表结构未唯一确定，或方案里仍有互斥分叉 → 先单选确认。选定前不写代码、不出实施蓝图。
3. 读全仓 docs 与触及子项目的 `docs/`。先搜本仓已有 util / 同构页 / plugins，禁止平行造轮子。
4. 对照样板（只读，不把装配步骤扩成新 skill）：
   - admin 列表：`apps/admin/src/views/system/user/`
   - admin 弹窗：`CcDialog` + `Edit*Form.vue`
   - server CRUD：`apps/server/src/modules/system/dept/`
   - uni 表单页：`apps/uni/src/pages/salary/calc.vue`
   - album 图库 / 同步：`apps/album/src/views/album/index.vue`、`apps/album/src/views/album/icloudSync/index.vue`
   - posterH5 编辑器：`apps/posterH5/src/views/editor/index.vue`
5. 默认先出方案：

```text
## 开发方案
要改：
- path — 改什么
不改：
- path — 为何不动
```

6. 问：「是否按方案改代码？」确认后才 Edit。默认不抽新抽象。
7. 改完按触及端验收（同 `/c-bugfix` 命令表）。Admin UI 对 [antdDesign.md](../../../apps/admin/docs/antdDesign.md)；Album UI 对 [apps/album/docs/antdDesign.md](../../../apps/album/docs/antdDesign.md)；posterH5 对 [posterH5.md](../../../apps/posterH5/docs/posterH5.md)。
8. 若改过业务源码，按 [docs/commentStandards.md](../../../docs/commentStandards.md) 自检清单核对并补齐缺注释。
9. 对照方案看 diff。报告已改文件、验证证据、待用户确认项（权限码、菜单、migration）、【范围外】。
10. 禁止自行 commit / push。migration 未经用户明确同意不得落盘。

用户说「直接改」只能省略展示方案，不能省略范围关卡与确认。
