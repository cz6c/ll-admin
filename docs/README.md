# 本仓规范与工作流

全仓共用约定在本目录。各端约定在对应子项目的 `docs/`。`.cursor/rules` 只保留改动范围约束。

## 工作流

| 调用 | 用途 |
|------|------|
| `/c-bugfix` | 修缺陷：锁范围 → 定位 → 方案 → 确认后改代码 → 验收 |
| `/c-dev` | 做需求：锁范围 → 读规范 → 方案 → 确认后改代码 → 验收 |

范围硬约束：`.cursor/rules/c-change-scope.mdc`。

## 全仓规范

| 文档 | 内容 |
|------|------|
| [fileNaming.md](fileNaming.md) | 文件与目录命名 |
| [commentStandards.md](commentStandards.md) | 注释与交付门禁 |
| [monorepoCore.md](monorepoCore.md) | pnpm、脚本、日期、复用 |

## 各端规范

| 子项目 | 文档 |
|--------|------|
| `@apps/admin` | [apps/admin/docs](../apps/admin/docs/README.md) |
| `@apps/album` | [apps/album/docs](../apps/album/docs/README.md) |
| `@apps/server` | [apps/server/docs/server.md](../apps/server/docs/server.md) |
| `@apps/uni` | [apps/uni/docs/uni.md](../apps/uni/docs/uni.md) |
| `@apps/posterH5` | [apps/posterH5/docs/posterH5.md](../apps/posterH5/docs/posterH5.md) |
| `@apps/docs` | [apps/docs/docs/writingStandards.md](../apps/docs/docs/writingStandards.md) |
| `@llcz/common` | [packages/common/docs/common.md](../packages/common/docs/common.md) |

`apps/upload` 只是静态上传目录，没有独立规范。

## 怎么读

1. 先读本目录全仓约定。
2. 再读本次触及子项目的 `docs/`。
3. 跨端联调时以 server 路径与各端 API 封装为准，不要混用 admin 的 `$http` 和 album 的 `invoke`。
