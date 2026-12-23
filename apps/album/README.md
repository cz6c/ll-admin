## 简介

`Ccode-admin` 是一款开源免费且开箱即用的中后台管理系统模版，也可用于学习参考。使用了最新的 `Vue3`、`Vite`、`Ant Design Vue`、`TypeScript`、`Pinia`、`VXE Table` 等主流技术开发。

## 预览

## 准备

- [node](http://nodejs.org/) 和 [git](https://git-scm.com/) -项目开发环境，node 版本建议`v16.18.1`以上
- [Vue3](https://v3.vuejs.org/) - 熟悉 Vue 基础语法
- [Vite](https://vitejs.dev/) - 熟悉 vite 特性
- [TypeScript](https://www.typescriptlang.org/) - 熟悉`TypeScript`基本语法
- [Es6+](http://es6.ruanyifeng.com/) - 熟悉 es6 基本语法
- [Vue-Router](https://next.router.vuejs.org/) - 熟悉 vue-router 基本使用
- [Ant Design Vue](https://antdv.com/) - 熟悉 UI 基本使用
- [Pinia](https://pinia.vuejs.org/) - 熟悉状态管理插件的基本使用
- [VXE Table](https://vxetable.cn/) - 熟悉表格组件基本使用

## 安装使用

本仓库为 monorepo，请在**仓库根目录**安装依赖；日常开发在 `apps/admin` 下执行脚本。

```bash
# 仓库根目录：仅安装 admin 及其 workspace 依赖（推荐）
pnpm setup:admin

# 或全量安装
pnpm install
```

### Web 端（浏览器）

```bash
cd apps/admin
pnpm run dev          # 或 bs:dev
pnpm run bs:build     # 生产构建
```

### 桌面端（Tauri）

```bash
cd apps/admin
pnpm run cs:dev       # 开发
pnpm run cs:build     # 打包（会先构建 sidecar）
```

## 桌面端首次开发环境清单

`cs:dev` / `cs:build` 依赖 Tauri 与 Rust 工具链，除 Node.js + pnpm 外还需以下环境（Windows）：

| 依赖 | 用途 | 安装方式 |
|------|------|----------|
| **Rust**（cargo / rustc） | Tauri 编译 | `winget install Rustlang.Rustup` 或 [rustup.rs](https://rustup.rs/) |
| **Visual Studio Build Tools**（含 **C++** 工作负载） | MSVC 链接器 `link.exe` | `winget install Microsoft.VisualStudio.2022.BuildTools`，安装时勾选「使用 C++ 的桌面开发」 |
| **Python 3.11+** | 构建 iCloud sidecar | `winget install Python.Python.3.12` |

**首次初始化（在 `apps/admin` 目录）：**

```bash
# 1. 构建 workspace 公共包（入口在 dist/，未提交到 git）
pnpm --filter @llcz/common build

# 2. 构建 sidecar → src-tauri/resources/icloud-sync-agent/
pnpm run cs:sidecar-build

# 3. 启动桌面端开发
pnpm run cs:dev
```

**说明：**

- 安装 Rust / Python 后需**重启终端**（或重启 IDE），确保 `cargo`、`python` 在 PATH 中。
- `resources/icloud-sync-agent/` 已加入 `src-tauri/.gitignore`，克隆后需执行一次 `cs:sidecar-build`。
- 登录/API 依赖后端时，另开终端在仓库根目录执行 `pnpm dev:server`。
- sidecar 开发细节见 [`sidecar/icloudSync/README.md`](./sidecar/icloudSync/README.md)。

## Git 贡献提交规范

- 参考 [vue](https://github.com/vuejs/vue/blob/dev/.github/COMMIT_CONVENTION.md) 规范 ([Angular](https://github.com/conventional-changelog/conventional-changelog/tree/master/packages/conventional-changelog-angular))

  - `feat` 增加新功能
  - `fix` 修复问题/BUG
  - `style` 代码风格相关无影响运行结果的
  - `perf` 优化/性能提升
  - `refactor` 重构
  - `revert` 撤销修改
  - `test` 测试相关
  - `docs` 文档/注释
  - `chore` 依赖更新/脚手架配置修改等
  - `workflow` 工作流改进
  - `ci` 持续集成
  - `types` 类型定义文件更改
  - `wip` 开发中

## 项目开发规范

### 目录按功能不同来划分

```yaml
├─build               #  项目打包目录
│  ├─vite               #  vite配置
│  │  ├─plugins           #  vite插件
│  │  │  ├─component.ts     #  vite插件配置
│  │  ├─index             #  vite插件统一注册
│  │  └─proxy             #  proxy跨域代理
│  └─utils            #  vite环境变量处理
├─public              #  公共静态资源目录
├─src                 #  src目录
├─src                 #  项目src目录
│  ├─api                #  数据请求
│  │  ├─public          #  页面公共api
│  │  └─system          #  系统设置页面api
│  ├─assets             #  静态资源
│  │  ├─style             #  css资源
│  │  ├─images            #  图片资源
│  │  └─svg               #  svg资源
│  ├─components         #  公共组件
│  │  ├─IconifyIcon           #  图标组件
│  │  │  └─index.vue
│  │  └─index.ts          #  组件统一注册
│  ├─directives         #  公共指令
│  │  ├─modules           #  指令模块
│  │  │  └─permission.ts      #  按钮权限指令
│  │  └─index.ts          #  指令统一注册
│  ├─layout             #  项目布局
│  ├─hooks              #  自定义hooks
│  ├─routes             #  路由
│  │  ├─modules           #  路由模块
│  │  │  └─system.ts      	#  系统设置路由
│  │  └─index.ts          #  路由统一注册
│  ├─store              #  状态管理
│  │  ├─modules           #  状态管理模块
│  │  │  └─auth.ts      	#  用户权限状态
│  │  └─index.ts          #  状态管理统一注册
│  ├─utils              #  工具
│  ├─views              #  页面
│  │  ├─system              #  系统设置
│  │  │  ├─components       #  页面组件
│  │  │  │  └─AddDialog.vue    #  新增组件
│  │  │  ├─useTable.vue        #  页面hooks
│  │  ├─ └─index.vue        #  列表页面
│  ├─APP.vue            #  页面入口
│  ├─config.ts          #  项目配置
│  ├─main.ts            #  入口文件
│  └─permission.ts      #  动态路由权限
├─types               #  类型文件目录
├─.env                #  公共环境变量
├─.env.development    #  开发环境变量
├─.env.test           #  测试环境变量
├─.env.production     #  生成环境变量
├─.eslintignore       #  eslint忽略文件配置
├─.eslintrc-auto-import  #  eslint
├─.eslintrc.js        #  eslint配置
├─.gitignore          #  git提交忽略文件配置
├─.prettierignore     #  prettierrc忽略文件配置
├─.prettierrc.js      #  prettierrc配置
├─.commitlint.config.js  #  git提交规范配置
├─index.html          #  index.html
├─package.json        #  依赖包管理以及命令配置
├─README.md           #  描述文件
├─tsconfig.json       #  ts配置文件
└─vite.config.ts      #  vite配置文件
```

### 代码书写规范

**命名规范**

- 组件命名统一使用大驼峰，页面命名统一使用小驼峰
- TS 类型文件命名统一后缀 .d.ts
- TS 定义类型统一使用大驼峰
- hooks 函数命名统一前面加 use
- store 状态模块命名后面统一加 Store
- handle 开头代表事件，

**工具约束代码规范**

除了约定的规范，可以借助一些工具和插件来协助进一步规范化。

- **vscode**：统一编辑器。
- **editorconfig**: 统一编辑器默认配置。
- **prettier**: 自动格式化代码。
- **eslint**: 检测代码语法规范和错误。
- **husky**:可以监听 githooks 执行，在对应 hook 执行阶段做一些处理的操作。
- **lint-staged**: 只检测暂存区文件代码，优化 eslint 检测速度。
- **commitlint**：在 githooks 的 pre-commit 阶段对 commit 备注信息进行检测。

### git 工作流

**分支管理**

- master，项目的主分支，管理生产环境代码
- develop，项目的测试分支，管理测试环境代码
- featrue，项目的开发分支，管理开发环境代码
- version，项目的版本分支，管理项目各版本代码

**开发部署工作流**

- 迭代版本：从 master 拉取代码到 featrue 下的新分支-->在新分支中开发新功能提交代码-->新功能开发完成后，合并新分支到 develop 触发测试环境构建-->测试没问题后，develop 合并到 master 触发生产环境构建-->测试并回归-->从 master 拉取代码到 version 下的新版本号分支
- 修复线上 bug：从 master 拉取代码到 featrue 下的新分支-->在新分支中修复 bug 提交代码-->合并新分支到 develop 触发测试环境构建-->测试没问题后，develop 合并到 master 触发生产环境构建-->测试并回归-->从 master 拉取代码到 version 下的新版本号分支

## 浏览器支持

本地开发推荐使用`Chrome 80+` 浏览器

支持现代浏览器, 不支持 IE

| [<img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/edge/edge_48x48.png" alt=" Edge" width="24px" height="24px" />](http://godban.github.io/browsers-support-badges/)</br>IE | [<img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/edge/edge_48x48.png" alt=" Edge" width="24px" height="24px" />](http://godban.github.io/browsers-support-badges/)</br>Edge | [<img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/firefox/firefox_48x48.png" alt="Firefox" width="24px" height="24px" />](http://godban.github.io/browsers-support-badges/)</br>Firefox | [<img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/chrome/chrome_48x48.png" alt="Chrome" width="24px" height="24px" />](http://godban.github.io/browsers-support-badges/)</br>Chrome | [<img src="https://raw.githubusercontent.com/alrra/browser-logos/master/src/safari/safari_48x48.png" alt="Safari" width="24px" height="24px" />](http://godban.github.io/browsers-support-badges/)</br>Safari |
| :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: | :-----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------: |
|                                                                                             not support                                                                                              |                                                                                            last 2 versions                                                                                             |                                                                                                  last 2 versions                                                                                                  |                                                                                                last 2 versions                                                                                                |                                                                                                last 2 versions                                                                                                |


