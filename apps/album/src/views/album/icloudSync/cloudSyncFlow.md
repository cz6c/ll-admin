# iCloud 同步 — 下载 / 云态 / 删云

> **产品目的：** iCloud 空间不够 → **单向同步到本地** → **显式删云腾空间** → 再 **同步到本地**，如此往复。  
> **职责：** catalog 落库 → 可续传下载 → 抽屉云管理 → 用户显式删云。  
> **页面：** `album/index.vue` + **`icloudSync/index.vue`** · `icloudSync/components/IcloudSyncFooter` · 双云共用 `album/cloudSync/`（`SyncJobFooter`、`useCloudSyncIntent` 等）· `useIcloudSyncJob`  
> **UI：** 忙时底栏；先勾选再操作；有可下载项时显示「开始同步」；列表四态 + 行内「查看」灯箱原图；`start_job` 可选 `assetIds`  
> **实现：** `src-tauri/src/icloud_sync/*` · sidecar · `api/icloudSync.ts`  
> **前置：** Apple ID 已登录（[loginFlow](./loginFlow.md)）  
> **不涉及：** `src-tauri/src/album/*`（相册纯本地）；**不做**双向冲突 / 上传 / 本地改动比对。

姊妹：[登录](./loginFlow.md) · [本地扫描](../loadingFlow.md) · [表目录](../schemaCatalog.md)

> **运行真相：** 硬规则 / 不变量以本文 + 代码为准。

---

## 核心场景（腾空间循环）

```mermaid
flowchart LR
  A[同步到本地] --> B[本地相册可浏览]
  B --> C[工具栏：勾选后从 iCloud 移除]
  C --> D[iCloud 腾出空间]
  D --> E[再次同步到本地]
  E --> A
```

| 原则 | 含义 |
|------|------|
| 单向 | 只「云 → 本地」；不上传、不比对本地是否被改过 |
| 单一拉取入口（UI） | 工具栏 **「开始同步」** = 全量 `cloud_only` 入队（不强制 catalog，不受筛选/勾选影响）；**「刷新」** 只刷新不下载；**「批量下载」** = 勾选子集入队 |
| 后端仍拆步 | `start_job` **不** re-catalog；`assetIds` 省略则全量 `cloud_only` 入队，传入则子集；刷新走 `TaskType::Catalog` |
| 抽屉列表 | 工具栏 + **元数据列表**（不铺缩略图；无常驻云态 Tab；列表常驻勾选）。行内「查看」开灯箱：本地 dest 优先，否则按需拉当前项 ORIGINAL。进度在**忙时底栏**。完成/失败结果可 × 关闭；关掉后 keep-alive 切页回来不再显示。回页静默补列表，不滚顶、不重走首次激活；未登录切走保留 2FA 现场。先勾选再点「批量下载 / 批量移除」；勾选不符时提示并只处理符合项。删云确认 Modal + 1.5s；不入 job |
| 本地排序 | 落盘 `{yyyyMMdd}_{HHmmss}_{id16}.ext` 于 `iCloudSync/<AppleID>/`（**Hidden 项**在 `…/Hidden/` 子目录；本地时区钟面；无原始 stem；换号靠账号子目录隔离），相册按文件名字典序近 Library 拍摄序；schema 无 `index_num` |
| 删云为腾空间 | 删云是产品主路径之一，不是附属功能 |
| 显式确认 | 绝不因「已下载」就自动删云；Modal + 1.5s |
| 本地优先保留 | 删云不删本地盘；相册右键只删本地不碰云 |
| 互斥 | 同步 / 刷新目录占 **`job_mem`**；删云**不入 job**，执行中用内存旗标与 sync/catalog 互斥（共用 sidecar） |
| 取消不抹统计 | 取消同步任务后，抽屉 cloud summary（如「待同步」计数）**保留**，不随 discard 清零 |
| UI 不堵主线程 | sidecar / SQLite / auth 相关 command 用 `async fn` + `spawn_blocking`；`icloudimg` 已后台拉图。登录与缩略图仍争 **sidecar 单飞锁** |

---

## Hidden 相册（iCloud Hidden Album）

> **不是** Shared Albums / 共享相册（需 `sharedstreams` API，当前**不支持**）。

| 项 | 约定 |
|----|------|
| 产品开关 | 已登录时同步页 **「同步设置」**（`app.db` → 当前账号 `sync_hidden_album`） |
| catalog | sidecar **双枚举**（library + Hidden 智能相册），**单次 `done` 响应**；Rust **一次** `persist_catalog_delta` / diff |
| 为何双枚举 | CloudKit 中 Hidden 与 library **互斥查询**，catalog 命令**无法**用单一 `view` 参数一次拉全 |
| UI | 抽屉**单一列表**混排（按 `sort_key` / 拍摄时间）；「来源」列显示图库 / 隐藏 / 共享 |
| 落盘 | `catalog_scope=hidden` → `{albumRoot}/iCloudSync/<AppleID>/Hidden/`；入库 `media.origin_album=Hidden` |
| 主相册墙 | 本地 discover 递归扫描相册根，Hidden 子目录文件**自然纳入**时间轴 |
| 开关 OFF | 不再 catalog / 列表不展示 hidden 行；DB 内已有 hidden 行**保留**；`mark_catalog_deletions` **仅删 library scope** |
| 开关 ON | catalog 带 `include_hidden=true`；列表 / summary 含 hidden；mark 删库对 hidden 行同样生效 |
| 删云 | 勾选移除所选（含已加载的 hidden 项）；无「移除全部」入口 |

```text
settings.syncHiddenAlbum
  → icloud_sync_refresh_catalog / start 串联 catalog
  → sidecar catalog { view: library, include_hidden: true }
  → items[].catalog_scope = library | hidden
  → Rust diff 落库 + dest_path 按 scope 选子目录
```

---

## 用户操作一览

| 操作 | 何时出现 | 行为 |
|------|----------|------|
| **开始同步** | 工具栏；空闲且有可下载项 | 确认后 `start_job` **全量**入队；不强制 catalog；不受当前筛选/勾选影响 |
| **批量下载** | 工具栏；空闲 | 先勾选；只下载勾选中的待下载/失败项 `start_job(assetIds)`；不强制 catalog |
| **批量移除** | 工具栏；空闲 | 先勾选；只移除勾选中已下载项；确认 Modal + 1.5s；一次性删云 |
| **刷新状态** | 工具栏；无未完成任务 | catalog + diff + reconcile，**不**入队下载 |
| **打开抽屉** | 已登录且无进行中任务 | 先读 SQLite 列表；**刚在抽屉内登录/换号**后必自动「仅刷新状态」一次；否则仅 **无目录**（`total=0` 或尚无 `lastCatalogAt`）时自动刷新 |
| **暂停 / 继续 / 取消** | 忙时底栏 | 与既有 job 控制一致 |
| **重新开始** | 失败时底栏 | discard → 同步到本地 |
| **同步 Hidden 相册** | 已登录时同步页「同步设置」 | 开关保存到当前账号 `sync_hidden_album`；下次 catalog /「同步到本地」生效 |
| **退出登录** | 抽屉标题栏 | 先 pause 运行中 worker → 清 session；**不 discard**；抽屉**内存列表清空**（SQLite 仍保留，换号/重登后 catalog 再展示） |
| **会话失效** | 下载中 auth 失败 | Rust → `paused_session`；**不 discard**；重登后续传 |
| **换号登录** | 抽屉登录面板换 Apple ID | discard 旧 job + 清前端 jobId |

**扫描中（`cataloging`）**：不可 pause / 取消；catalog 线程结束后若 job 已被 discard 则自动 abort，不写库。

**任务占用提示**：有未完成任务时，云列表操作禁用；文案为「有任务进行中，请取消或等待结束后再操作」（**不**引导「暂停」）。

---

## 一眼看懂

### A. 下载主路径

```mermaid
flowchart LR
  R[同步到本地 / 仅更新状态] --> B["catalog 全量枚举<br/>+ 可选 Hidden"]
  B --> C[diff 落库]
  C --> D[mark 删除]
  D --> E[reconcile 本地缺失]
  E --> S{主路径?}
  S -->|同步到本地| F[cloud_only 入队]
  S -->|仅更新状态| Z[done]
  F --> G[auth_probe]
  G --> H[download_batch]
  H --> I{pending 空?}
  I -->|否| H
  I -->|是| J[done + job 快照]
```

| 步 | 发生什么 | 用户看到 |
|----|----------|----------|
| 0 | **刷新**：`catalog` 全量枚举 → diff 落库（含元数据）→ mark 删 → reconcile；**不**入队 | 文案「正在刷新…」（无进度条） |
| 1 | `start_job` → 将当前 `cloud_only` 绑到 sync job，立刻返回 `jobId` | FAB / 状态卡进度 |
| 2 | `auth_probe` → `running` | 进度 % |
| 3 | 组批 → `download_batch` | 进度推进 |
| 4 | pending 空 → `done`；session 失效 → `paused_session` | 主按钮切换 |

无待同步项时 `start_job` 报错。UI「同步到本地」自动先刷新再入队；工具栏「刷新状态」只做步骤 0。

### B. 删云主路径（腾空间）

```mermaid
flowchart LR
  A[抽屉选中已拉取项] --> B[Modal + 1.5s]
  B --> C[一次性 invoke]
  C --> D[sidecar delete_assets 分批]
  D --> E{ok?}
  E -->|是| F[DELETE assets 行]
  E -->|否| G[计 failed，行仍 synced]
```

| 步 | 发生什么 | 用户看到 |
|----|----------|----------|
| 1 | Modal 确认（Live 默认成对 still+mov） | 冷却 1.5s |
| 2 | 读库 CPL + **本地 `dest_path` 必须 is_file** | 缺文件则 reject（需先同步或刷新 reconcile） |
| 3 | 命令内分批调 sidecar（**不入 job_mem / queue**） | `$feedback.loading` 蒙层；与 sync 互斥 |
| 4 | 成功 → **DELETE assets 行**（本地 media/文件不动） | toast → 刷新列表 |
| — | catalog 刷新覆盖：库中不见的行 **硬删除** | — |

**门禁：** 有未完成 sync/catalog 或一次性删云进行中时禁用删云 / 刷新 / 开同步。

### C. 刷新 iCloud 目录

与「同步到本地」后端仍分离：共用 `persist_catalog_delta(..., enqueue=false)`（diff + reconcile，**不**写 pending），job 类型为 `TaskType::Catalog`，完成后即 `done`。UI 主路径在 catalog `done` 后自动调 `start_job`；「仅更新状态」则停在此处。

---

## 硬规则（改代码勿破）

1. **每个 sync job 不 catalog**；diff 仅「刷新 iCloud 状态」。再次拉取新增 → 先刷新再 **新** `start_job`。
2. catalog（刷新）落库顺序：**prepare_catalog_keys_temp → diff（apply，不入队）→ mark_catalog_deletions → reconcile（in-catalog）**；**开始同步**再 `enqueue_cloud_only_for_sync`。
3. 开始同步前若无 `cloud_only` 可入队 → 拒绝并提示先刷新；catalog 后孤儿 `cloud_only` 靠下次「开始同步」入队。
4. 下载循环只用 `auth_probe`，**禁止**带密码 `auth`。
5. **active job** 内 `done + pending + failed = total`（**UI / job 快照按逻辑资产**，Live still+mov=1；下载 queue 仍按 part 行）；sync job 结束 `finalize_job_download` 写快照并释放 `download_status`。
6. Live = still + mov 两行（无 `index_num`）；**UI 一律按一张计**（列表隐藏 mov、summary / 进度 / 删云 toast 同口径）。
7. CDN **410/404 ≠ session** → 单文件 lookup 重试。
8. **`assets` 跨 job 唯一** `(apple_id, asset_id, part)`。
9. 用户删云：**一次性** sidecar 删除；成功 → **硬删 assets 行**（本地 media/文件不动）；**不**写 queue / 不入 `job_mem`。
10. **绝不静默自动删云端**（Modal + 1.5s）。
11. **本地文件缺失**：不在列表展示单独态；catalog 时 **`reconcile_synced_missing_local_files_in_catalog`**（仅扫本次 catalog 仍存在的 `synced` 行）写回 `cloud_only`（清 `dest_path`）。全库版 `reconcile_synced_missing_local_files` 保留供单测/诊断。
12. sync/catalog 用 `try_claim_job`；删云用内存旗标；`require_no_incomplete_task` 拦截并行。
13. **删云前本地必须在盘**；否则 `rejected_local_missing`。
14. **主动退出不 discard**；**换号登录 discard**；**会话失效 paused_session 不 discard**。
15. **同步落盘后静默写入相册 media**：`enqueue_thumbs_from_sync` 只 upsert `media.db`（origin / `origin_filename` 等）；**不**入出图 pending、**不**启 worker，避免同步中底下宫格「加载文件」进度。任务完成后 UI 轻提示；用户点「刷新」走 `album_scan` 再挂列表并出图。盘上已存在跳过下载时同样静默 ingress。`origin_filename` 保存云侧原名，catalog 硬删后仍可恢复。
15. **`modified_cloud` 已并入 `cloud_only`**（schema v3 迁移）；diff 的 modified 也写 `cloud_only`。
16. 删云成功 **DELETE assets 行**（同步表只反映云端）；本地 media/文件不动。
17. catalog 刷新覆盖：不见于 catalog 的行硬删除。
17. **catalog diff 前** 调用 `prepare_catalog_keys_temp`；`mark_catalog_deletions` / `enqueue_outstanding_for_full_sync` / in-catalog reconcile **依赖该临时表**，禁止逐行 N 次 SQL 旧路径。
18. **`assets` 产品元数据**：`capture_at` / `added_at` / `latitude` / `longitude` 随 catalog 落库；**不**落 favorite / album / CPL 全量字段。下载入库时复制到 album `media`（origin 字段）；之后两库解耦。
19. **持久库仅 `assets`**：无 `jobs` 表、无 `cloud_delete_queue`、无 `assets.index_num`、无 `cloud_cursors`；**不**维护 `user_version` 迁移。任务在 `job_mem`；删云一次性硬删行。
20. **Hidden 相册**：仅 **Hidden 智能相册**（非 Shared Albums）；catalog 双枚举、Rust 单 diff；`catalog_scope` 区分落盘与 mark 删库 scope。
21. **`sync_hidden_album=false`**：`load_sync_assets` / summary **过滤** hidden 行；catalog **不传** `include_hidden`；已下载 hidden 文件与 DB 行保留。

---

## 速查

### 任务类型 `job_mem.task_type`

| type | 含义 |
|------|------|
| `sync` | 开始同步（入队下载） |
| `catalog` | 仅刷新 iCloud 目录 |

> 删云**不**创建 job；`cloud_delete` 仅为历史枚举残留，前端/进度卡不再分支展示。

### 任务状态 `job_mem.status`

| status | 含义 | 用户动作 |
|--------|------|----------|
| `cataloging` | 枚举图库 | 等待（不可 pause/取消） |
| `pending` | 已建库，即将下载 | — |
| `running` | 批量下载中 | 暂停 / 取消 |
| `paused_user` | 手动暂停 | 继续 / 取消 |
| `paused_session` | 登录失效 | 重登 → 继续 / 取消 |
| `done` | 全部处理完 | **开始同步** / **删云** / **刷新** |
| `failed` | 锁定/限流/catalog 挂 | **重新开始** |

### 云态 `assets.cloud_state`（持久）

| 态 | UI 文案 | 含义 |
|----|---------|------|
| `cloud_only` | 待同步 | catalog 有、未下载（含原 `modified_cloud`） |
| `synced` | 已同步 | 已下载且 catalog 未报改/删 |

> 旧态 `cloud_delete_queued` / `failed_delete` / `deleted_cloud_pending` 已废弃；删云成功或 catalog 不见直接 **DELETE** 行。

**派生（不写库；列表无 Tab，仅格子态 / summary）**

| 态 | UI 文案 | 条件 |
|----|---------|------|
| `download_failed` | 同步失败 | 活跃 **sync** job 内 `download_status=failed`；任务结束后 finalize 清空 |

### 命令

| 命令 | 作用 |
|------|------|
| `icloud_sync_start_job` | sync：将已有 `cloud_only` 入队 + 下载（不 catalog） |
| `icloud_sync_refresh_catalog` | catalog only：diff + reconcile 落库，不入队下载 |
| `icloud_sync_active_task` | 当前账号未完成任务状态（sync / catalog） |
| `icloud_sync_resume_job` / `pause_job` | 续传 / 暂停 |
| `icloud_sync_discard_job` | 取消/丢弃任务（`discard_task` 按 task_type 分支） |
| `icloud_sync_logout` | 清 sidecar + session（**不**清内存 job；换号 discard） |
| `icloud_sync_get_settings` / `save_settings` | 含 `syncHiddenAlbum` / `syncSharedLibrary`；catalog 带回 `cloudkitUserRecordId` |
| `icloud_sync_load_assets` | 抽屉云列表（`cloud_state` 筛选；`checkLocalFile=false` 全量轻量元数据；前端 vxe-table 虚拟滚动） |
| `icloud_sync_get_cloud_state_summary` | summary 计数（逻辑资产；Live=1） |
| `icloud_sync_delete_assets` | 一次性删云所选（本机保留） |

### 事件

| 事件 | 用途 |
|------|------|
| `icloud-sync://progress` | FAB 水球 / 忙时底栏进度（仅 sync/catalog） |
| `icloud-sync://job-status` | 状态卡 / 后台通知 |
| `icloud-sync://cloud-state-changed` | 抽屉云列表 / summary 刷新 |

---

## Catalog diff（`persist_catalog_delta`）

**策略：降级 B** — sidecar **无** catalog 原生 delta API，每次 **全量枚举** + 本地 fingerprint 比对（**不是** incremental / changeToken 增量）。

```text
sidecar catalog 全量枚举（library；syncHiddenAlbum 时 sidecar 追加 Hidden 枚举）
  → catalog_to_asset_rows（Live = still + mov 两行；携带 catalog_scope）
  → load_existing_baselines
  → classify_catalog_rows
  → prepare_catalog_keys_temp（写入 TEMP 表，供后续批 SQL 复用）
  → apply_catalog_delta（刷新：不入队；仅更新 cloud_state）
  → mark_catalog_deletions（NOT EXISTS temp；OFF 时仅删 catalog_scope=library 行）
  → reconcile_synced_missing_local_files_in_catalog（仅 temp 内 synced 行 + is_file）
  →（开始同步时）enqueue_cloud_only_for_sync（不含 sync_skipped 存量行）
  → set_job_catalog_counts → emit cloud-state-changed
```

### Fingerprint（判「变没变」）

```text
fingerprint = sort_key | original_filename | media_kind
```

- `sort_key`：Library = `capture_at`，Recents = `added_at`
- diff 粒度：**`(asset_id, part)`**；Live 的 still/mov **分行** classify（列表 UI 合并展示，取更差一侧）

### 分类与写库

| 分类 | 条件 | DB 效果 |
|------|------|---------|
| **Added** | 库内无此行 | INSERT → `cloud_only` + `pending` |
| **Modified** | fingerprint 变 / **`cpl_asset_change_tag` 变** | UPDATE → `cloud_only` + `pending`（重下） |
| **MetadataRefresh** | fp + changeTag 不变，仅产品元数据变（时间/GPS/CPL 名） | UPDATE 元数据；**不改** `cloud_state` / `download_status` |
| **Unchanged** | 全部一致 | **跳过逐行 UPDATE**；批量 `last_catalog_at` |
| **Deleted** | 库内有、catalog 无（`mark_catalog_deletions`） | **硬删除** assets 行 |

日志示例：

```text
icloud catalog delta job {id}: added=… modified=… meta_refresh=… unchanged=… skipped=… deleted=… enqueued=…
```

`skipped` = Unchanged 且未做逐行 UPDATE 的行数。

### 产品元数据（schema v4，`assets` 表）

| 列 | 来源 | 用途 |
|----|------|------|
| `capture_at` | sidecar `asset_date` | 拍摄时间；按日分组 / 列表「拍摄时间」 |
| `added_at` | sidecar `added_date` | 加入图库时间 |
| `latitude` / `longitude` | CPL `locationLatitude/Longitude`（有 GPS 才写） | 后续地图 / 地区分组 |
| `sort_key` | 仍保留 | catalog 排序；Recents 任务下可能 = `added_at` |
| `catalog_scope` | sidecar `catalog_scope`：`library` \| `hidden` | 落盘子目录、列表过滤、mark 删库 scope |

- v3 → v4 迁移只加列；**旧行 NULL**，点「刷新 iCloud 状态」或「开始同步」后补齐。
- `catalog_scope` 列随 Hidden 功能追加（`ALTER TABLE`，默认 `library`）。
- **未落库**：favorite、**系统 hidden 位**（单独布尔）、caption raw、album 成员、CPL 全量 JSON；Hidden **相册成员**用 `catalog_scope=hidden` 表达。

### 列表 / 筛选

- `icloud_sync_load_assets` 日期筛选：**优先 `capture_at`**，空则回退 `sort_key`（`substr(..., 1, 10)`）。
- 抽屉「拍摄时间」列：展示 `captureAt ?? sortKey`。
- Live：DB 仍两行；Rust + `icloudSyncCloudList.ts` 合并 still/mov，云态取 **更差** 一侧。
- Hidden：`syncHiddenAlbum=false` 时 Rust 列表 / summary **不返回** hidden 行；开启后混排，UI 🔒 标记。

**步骤 reconcile + enqueue 顺序不可颠倒**：先 reconcile 再 enqueue，否则「本地已删文件」进不了本次下载队列。

**enqueue 的意义：** discard 或 unchanged diff 后，注册表仍可能有 `cloud_only` 但 `download_status=NULL`；无此步会「扫完 0 待下载」。

---

## 前端组件职责

| 组件 | 职责 |
|------|------|
| `icloudSync/index.vue` | 登录/列表；常驻勾选工具栏（开始同步 / 批量下载 / 批量移除）+ 原图灯箱 |
| `useCloudSyncIntent` | 历史意图先行 helper；当前 iCloud 页已改为先勾选再操作，本页不再引用 |
| `IcloudSyncFooter` → `SyncJobFooter` | 忙时底栏展示壳 + iCloud 主按钮/暂停/取消 |
| `useIcloudCloudDeleteRunner` + 抽屉底栏 | 删云进度/结果（只读）；确认仍在 `$feedback.confirm` |
| `useIcloudSyncJob` | 共享 **单任务** 状态（`icloud_sync_active_task`）、事件、按钮逻辑 |
| `IcloudSyncAuthPanel` | 抽屉内登录/2FA；换号 discard；退出在抽屉标题栏 |
| `icloudSyncCloudList.ts` / `loadIcloudSyncCloudList.ts` | Live 行合并 / 抽屉取数；角标文案见 `cloudSync/cloudSyncStateDisplay.ts` |

---

## 排查

| code / 现象 | 动作 |
|-------------|------|
| `task_active` | 取消或等待当前任务后再操作 |
| 扫完 0 待下载但抽屉很多「待同步」 | 查 discard 后是否重新 start；查 reconcile + enqueue 顺序 |
| 本地文件删了仍显示「已同步」 | 点「刷新 iCloud 状态」或「开始同步」触发 reconcile |
| `session_expired` | 重登 → 继续 |
| `auth_failed`（下载/删云单条） | **不**整 job `paused_session`；查单条 message |
| `account_mismatch` | 重新开始 |
| 删云 rejected 缺 CPL | 开始同步或刷新 catalog |
| 删云 rejected 本地缺失 | 先同步到本地，或 refresh/start 触发 reconcile 后再删 |
| 同步中无法删云/刷新 | 预期；等 pause/done/cancel 后再操作 |
| 移除成功但列表仍有项 | 预期：态为「已移除」，非从列表消失；旁标「本地仍在/本地已无」反映 dest 是否还在盘上 |

调试：`pnpm run cs:dev` · `cargo test --lib icloud_sync` · 改 `src-tauri` 后 **`cargo check` 须 0 warnings**（见 `apps/album/docs/rustTauri.md`）

### 在线预览（列表灯箱）

- 列表不拉 thumb；协议 `icloudimg` `k=original` 仅灯箱当前项
- 本地 dest 在盘则直接出图：HEIC 转 JPEG；MOV/HEVC 转 H.264。未同步则 sidecar `preview_probe` `size=original` 拉 ORIGINAL
- `thumb` / `medium` 探针仍不回落 ORIGINAL
- 缓存：`<appData>/previewCache`（与 HEIC 全尺寸图、播放代理同目录）；并发门闩 2

---

## 明确不做

- 「检查新照片」/ `incremental` 同步模式 / sidecar **真增量** catalog（无 native delta API）
- **Shared Albums / 共享相册**（与 Hidden 智能相册不同 API）
- 列表批量拉 thumb / 在线 **medium**（灯箱只拉当前项 ORIGINAL）
- diff 层 Live **成对合并判态**（still/mov 分行 classify 即可；列表已合并展示；仅边缘脏数据可能 part 不一致）
- 任务内 per-file 列表 UI（`list_asset_tasks` 保留供诊断）
- 双向同步 / 上传 / 本地指纹冲突检测
- 列表「本地缺失」单独 Tab（已合并进「待同步」+ catalog reconcile）
- `assets` **全量 CPL 元数据**落库（只存产品会用字段，见上表）
