# Docs（VitePress）编写约定

本文件是文档站自身的项目规范，**不是** VitePress 站点页面。站点配置已排除 `docs/**`。

项目开发约定不写进本站正文；全仓入口是仓库根目录 [docs/README.md](../../../docs/README.md)，各端约定在各项目自己的 `docs/`。

## 结构

- 配置：`.vitepress/config.mts`（nav、sidebar、站点标题）。
- 文档正文：`guide/`、`product/`；首页 `index.md`。
- 开发：`pnpm dev:docs`（monorepo 根目录）；构建产物 `.vitepress/dist`。

## 当前站点范围

站点主线仍是 **admin + server** 上手与联调，外加薪算狮产品说明。仓库里还有 `album`、`uni`、`posterH5`、`packages/common`：

- 写总览或部署时可以点名这些子项目，但不要把 album 的 Tauri / Rust 写进 admin 章节。
- admin 章节必须写明：`@apps/admin` 是纯 Web。
- 不要把各端 `docs/` 规范复制进 `guide/`；需要时用链接指向仓库内规范路径即可。站点构建读不到仓库外路径时，用文字说明「见各项目 docs」。

## 编写约定

- 文档语言：**中文**。
- 新增页面后同步更新 `config.mts` 的 **nav** 与 **sidebar**。
- 描述 admin/server 联调时，引用现有 guide 页面（如 `guide/server`、`guide/admin`、`guide/full-link`），勿重复造文档结构。
- 与代码变更同步：接口、部署、功能地图等以实际代码为准更新对应 guide。功能地图目前仍偏平台 CRUD，补业务能力（授权、工资条、海报）时按真实模块写，不要编造未落地页面。
