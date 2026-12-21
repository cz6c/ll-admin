# 云相册备份助手 · 商品化落地方案

> 目标：把 `apps/album`（Tauri 桌面应用）收敛为「纯 iCloud 同步 + 本地浏览」的买断制商品，走闲鱼等平台发售。
>
> 已定决策：
> - 产品正式名：**云相册备份助手**；identifier：`com.cz6.icloudsync`
> - 纯 iCloud 同步工具定位；本地相册浏览保留
> - AI 擦除 / 高清修复 / 重复清理保留为亮点；模型沿用现有按需下载（不进安装包）；不做统一磁盘仓 / 断点续传（最快落地）
> - 买断授权：首启输激活码 + 上报机器码 → `apps/server` 校验并绑定 → 下发唯一码落本地；**三者对应（激活码 ↔ 机器码 ↔ 下发码）**；之后只看本地有无下发码（不做定期在线鉴权）；不做 RSA / keyring 双写
> - 一机一码：同一激活码绑定首台机器；他机再用同一码 → 拒绝（须卖家解绑/重置后再激活）
> - 激活 API 挂现有 `apps/server` 公网部署；客户端由 Rust `reqwest` 转发；后端根地址统一 `VITE_BASE_URL`（开发 `http://localhost:6060`、预发 `http://47.107.91.20:6060`、生产 `https://api.2415.tech`），激活与后续埋点共用
> - 首发包：**不做** updater
> - 不做官网；B1（QQ 空间同步）、B5（批量改拍摄时间）、B6（批量删除本地）隐藏入口、代码保留
> - 实施进度：阶段 1/3/4.1 已落地；`license_code` migration + `init.sql` 已同步

## 一、最终功能形态

| 状态 | 功能 |
|---|---|
| 保留-主链路 | iCloud 登录/2FA、增量同步、删云、任务队列、托盘、关闭到托盘、开机自启、落盘设置 |
| 保留-浏览 | 本地相册图库宫格 / 文件模式 / 年份轴 / MediaViewer 灯箱 / LivePhoto 播放 |
| 保留-亮点 | AI 擦除（migan inpaint）、高清修复、重复照片清理（本地算法，无大模型仓） |
| 隐藏（摘入口、留代码） | B1 QQ 空间同步、B5 批量修改拍摄时间、B6 批量删除本地 |

## 二、实施阶段

### 阶段 1：功能收敛（纯前端改动，不动 Rust）

1. 摘 Qzone 入口
   - `apps/album/src/views/album/index.vue`：移除 `AlbumQzoneSync` import 与浮动触发球
   - `apps/album/src/components/SettingsModal/index.vue`：删除 Qzone 设置卡（落盘目录表单项）
   - `apps/album/src-tauri/tauri.conf.json`：CSP 删除 `qzoneimg:` / `http://qzoneimg.localhost` 白名单
   - Rust `qzone_sync` 模块、caps 权限保留不删
2. 摘 B5/B6
   - `apps/album/src/views/album/index.vue`：更多菜单移除「修改拍摄时间」「批量删除本地」，移除 `CaptureAtRewriteModal` import 及相关状态（`captureRewriteOpen` 等）
   - 右键菜单去掉「删除本地」项
3. MediaViewer 工具栏保留擦除/修复入口；确认无「删除本地」残留入口

验收：起壳后界面无 Qzone / 改拍摄时间 / 删除本地入口；iCloud 同步、浏览、擦除、修复、重复清理正常。

### 阶段 2：模型按需（维持现状即可，不阻塞首发）

- 擦除 / 修复已走按需下载（Cache Storage / IDB + hf-mirror 等）；首发不新建 `modelStore`、不断点续传、不迁 `app_data_dir`
- 仅在验收时确认：全新环境首次点擦除/修复能下完并可用；无网有明确失败提示
- 包体瘦身若需要，二期再统一 manifest

### 阶段 3：买断授权（一机一码）

#### 流程

```text
无本地下发码 → 激活页输入激活码
       ↓
客户端采集 machineId（机器码）
       ↓
Rust POST /license/activate { code, machineId }（前端只 invoke 激活码）
       ↓
服务端校验并写入绑定：
  - 码不存在 / 已吊销 → 拒绝
  - 码未绑定 → 绑定 machineId，生成 licenseToken，三者落库对应
  - 码已绑定且 machineId 相同 → 返回原 licenseToken（重装同机可恢复）
  - 码已绑定且 machineId 不同 → 拒绝（一机一码）
       ↓
客户端写入 app_data_dir/license.token（仅下发码；可选同文件旁记尾号便于展示）
       ↓
之后每次启动：本地有 token → 进主界面；无 → 激活页
（不做定期在线 verify）
```

绑定关系：`激活码 code` ↔ `机器码 machineId` ↔ `下发码 licenseToken`（一码一机）。

不做：定期鉴权、RSA、keyring 双写。要做：激活时上报机器码、服务端强制一机绑定。

#### 3.1 服务端（`apps/server` 新增 license 模块，独立表）

- 表 `license_code`：
  - `code` 激活码（唯一）
  - `status`：未激活 / 已激活 / 已吊销
  - `machine_id` 绑定机器码（激活后非空）
  - `license_token` 下发唯一码（唯一）
  - `activated_at`、`remark`（买家闲鱼 ID，可选）
- 接口（不挂后台菜单，跳过登录 Guard，须限流）：
  - `POST /license/activate`：`{ code, machineId }` → 按上表规则返回 `{ licenseToken }`
- CLI：
  - `license:gen N` 批量生成激活码
  - `license:reset <code>` 清空 `machine_id` / `license_token`、状态改回未激活（换机用）
  - `license:revoke <code>` 吊销

#### 3.2 客户端（`apps/album`）

- Rust：采集 `machineId`（Windows：MachineGuid + C: 卷序列号 + hostname hash；失败则降级，须可复现）
- 读/写 `app_data_dir/license.token`；启动：有 token → 主界面，无 → 激活页
- 激活页：只传激活码 `invoke license_activate`；Rust 采集 machineId、`POST /license/activate`、成功写 token
- 基址：各环境 `.env.*` 的 `VITE_BASE_URL`（须绝对地址）；Rust 编译期注入，运行时同名变量可覆盖；前端读 `productConfig.apiBase`
- 设置页可选展示「已激活 / 激活码尾号」（不挡首发）
- 提示文案：他机已绑定 →「该激活码已在其他设备使用，请联系卖家解绑」；同机重装 → 用原码再激活即可取回 token

验收：无 token 进激活页；首次激活成功后断网可启动；同机删 token 后用原码可再激活；他机同码被拒；`license:reset` 后新机可激活。

### 阶段 4：品牌与交付

1. 更名：`productName` / 窗口标题 → **云相册备份助手**；`identifier` → `com.cz6.icloudsync`（旧 `com.ll.admin` 数据不迁移）
2. 图标：有新 logo 后 `pnpm icon` 重生成（无新图可暂用现有图标首发）
3. ~~自动更新~~：**首发包不做**；二期再接 `tauri-plugin-updater`
4. Release：tag `album-v*` → 构建 NSIS → 挂下载处（GitHub Releases 或你指定网盘）；CI 可后置，先本地 `cs:build` 出包也行
5. 代码签名：先不签；发货话术附 SmartScreen「仍要运行」
6. 杀软误报：发货话术附添加信任；误报高则二期重写 sidecar

### 阶段 5：发售物料（闲鱼）

1. 演示图 3 张：同步进度、相册宫格、AI 擦除前后对比
2. 文案：原画质增量备份、断点续传、隐藏相册/共享图库、一次买断、非 Apple 官方（免责）
3. 交付：付款 → 安装包链接 + 激活码 → 激活即用；换机由卖家 `license:reset` 后买家在新机重激活；同机重装用原码即可
4. 定价：¥68-98 试水，前 20 单低价换评价

## 三、执行顺序（最快可卖）

| 序 | 阶段 | 产出 |
|---|---|---|
| 1 | 阶段 1 功能收敛 | 纯同步工具 UI |
| 2 | 阶段 3 极简授权 | 可卖最小闭环 |
| 3 | 阶段 4.1 更名（+ 有空再 CI） | 可分发安装包 |
| 4 | 阶段 5 物料 | 上架 |
| 5 | 阶段 2 / updater / 签名 | 二期 |

## 四、工程约束（仓库规范）

- monorepo：pnpm + turbo；系统默认 node 版本不符，命令前加
  `$env:Path = "C:\Users\chenzhibin\AppData\Roaming\nvm\v22.23.2;" + $env:Path`，并用 `corepack pnpm ...`
- 安装依赖必须全量 `corepack pnpm install --no-frozen-lockfile`，禁止 `--filter` 安装
- 目录 camelCase，禁 `-`/`_`；`@llcz/common` 纯 TS 禁引入 Vue
- Tauri command 用 `pub async fn` + `spawn_blocking` 处理阻塞 IO
- admin 保持纯 Web（不得回引 Tauri 依赖）
