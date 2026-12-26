<!--
  iCloud 同步主页
  职责：整页登录 / 云端列表 / 先勾选再操作；忙时底栏进度；桌面进度球由 Rust 控制
  主流程：hydrate → 保存目录 → 登录 → 工具栏（开始同步 / 批量下载 / 批量移除 + 早于某日筛选 + 文件名搜索 + 刷新）→ 列表；查看打开原图灯箱
  操作：列表常驻勾选；批量下载/移除只处理勾选中符合状态的项；开始同步下载当前账号全部可下载项
  同步完成：有失败项时可按上次入队 id 重试（任务结束后失败行会回到待下载）；完成底栏关掉后切页回来不再显示
  keep-alive：回页只静默补列表，不重走首次激活；未登录切走保留登录/2FA 现场
  @note 方案 3：全量轻量元数据进内存；列表用 vxe-grid 虚拟滚动；列表不拉缩略图
-->
<script setup lang="ts">
import IcloudSyncAuthPanel from "./components/IcloudSyncAuthPanel.vue";
import IcloudOriginalViewer from "./components/IcloudOriginalViewer.vue";
import IcloudSyncFooter from "./components/IcloudSyncFooter.vue";
import IcloudSyncSettingsModal from "./components/IcloudSyncSettingsModal.vue";
import { getAlbumSettings, saveAlbumSettings } from "@/api/album";
import { open } from "@tauri-apps/plugin-dialog";
import { formatUserFacingError } from "@/utils/userError";
import { useCsSettingsModal } from "@/composables/useCsSettingsModal";
import type { CloudSyncDeleteNormalizedResult } from "../cloudSync/cloudSyncDelete";
import { useIcloudCloudDeleteRunner } from "../cloudSync/useCloudSyncDeleteRunner";
import { cloudStateLabel, cloudStateTagColor } from "../cloudSync/cloudSyncStateDisplay";
import { loadIcloudSyncCloudList } from "./loadIcloudSyncCloudList";
import type { VxeGridInstance, VxeGridPropTypes, VxeTableEvents } from "vxe-table";
import {
  deleteIcloudSyncAssets,
  formatIcloudSyncError,
  getIcloudSyncCloudStateSummary,
  isIcloudSessionAuthFailure,
  ICLOUD_SKIP_REASON_SHARED_OTHER_CONTRIBUTOR,
  ICLOUD_SYNC_CLOUD_DELETE_PROGRESS_EVENT,
  type IcloudSyncCloudStateSummary,
  type IcloudSyncDeleteAssetItem
} from "@/api/icloudSync";
import {
  cloudListRowsToAssetItems,
  cloudListDisplayState,
  cloudListDisplayFilename,
  cloudStateTooltip,
  type IcloudSyncCloudListRow
} from "./icloudSyncCloudList";
import { isIcloudCaptureBeforeDay } from "./icloudCaptureBeforeFilter";
import $feedback from "@/utils/feedback";
import { dateUtil } from "@llcz/common";
import dayjs, { type Dayjs } from "dayjs";
import { useDebounceFn, useElementSize, useThrottleFn } from "@vueuse/core";
import { useIcloudSyncJob } from "./useIcloudSyncJob";
import { isTauri } from "@/utils/tauri";

defineOptions({ name: "AlbumIcloudSync" });

const router = useRouter();
const { open: openCsSettings } = useCsSettingsModal();

type CloudListDisplayRow = IcloudSyncCloudListRow & {
  displayFilename: string;
  displayStateLabel: string;
  /** a-tag color：success / processing / error / default */
  displayStateTagColor: string;
  /** 来自 iCloud Hidden 相册 */
  isHidden: boolean;
  /** 来自 Shared Photo Library */
  isShared: boolean;
};

const {
  isLoggedIn,
  maskedCurrentAppleId,
  cloudStateTick,
  downloadProgressTick,
  canManageCloudSpace: canManageCloudSpaceFromJob,
  refreshingCatalog,
  isCataloging,
  isCatalogTask,
  isSyncTask,
  starting,
  hasIncompleteTask,
  onRefreshCatalog,
  onStartSelected,
  onStartAll,
  onLoggedIn,
  onLogoutAccount,
  hydrateFromStorage,
  refreshAccountSettings,
  reportBusinessError,
  takeCatalogRefreshAfterLogin
} = useIcloudSyncJob();

const loggingOut = ref(false);
/** 已登录时打开的当前账号同步开关弹窗 */
const syncSettingsOpen = ref(false);
/** 页面在 keep-alive 下是否处于激活态；进入主页时刷账号与列表 */
const pageVisible = ref(true);
/** 保存目录（下载落在 rootDir/iCloudSync） */
const rootDir = ref("");
/**
 * 首屏尚未读完相册设置。
 * 若不门禁，刷新会先闪「先选保存目录」。
 */
const bootstrapping = ref(true);

/** 轻量全量单次拉取上限（与 Rust clamp 一致） */
const CLOUD_META_CHUNK = 2000;
const cloudTotal = ref(0);
/** 当前筛选下全量展示行（轻量元数据；表格虚拟滚动只挂可视行） */
const cloudRows = ref<CloudListDisplayRow[]>([]);
const cloudSummary = ref<IcloudSyncCloudStateSummary | null>(null);
const loadingCloud = ref(false);
/** 文件名搜索框；真正请求用 applied，避免每个按键都拉全量 */
const filenameKeyword = ref("");
const filenameKeywordApplied = ref("");
/** 只展示早于该日 00:00 的项；null 为不按时间筛 */
const captureBeforeDate = ref<Dayjs | null>(null);

/** 日期控件与 @llcz/common 各带一份 dayjs，交给控件时断言 */
function asPickerDay(value: ReturnType<typeof dateUtil>): Dayjs {
  return value as unknown as Dayjs;
}

/** DatePicker 快捷：一年前 / 半年前（写入对应日，列表仍按「早于该日」筛） */
const captureBeforePresets = computed(() => [
  { label: "一年前", value: asPickerDay(dateUtil().subtract(1, "year").startOf("day")) },
  { label: "半年前", value: asPickerDay(dateUtil().subtract(6, "month").startOf("day")) }
]);
/** 最近一次勾选下载的 assetId；任务结束后失败行回到待下载，重试仍按这批 id 入队 */
const LAST_DOWNLOAD_IDS_KEY = "icloudSync.lastDownloadAssetIds";
const lastDownloadAssetIds = ref<string[]>(readLastDownloadAssetIds());

/** 读取本会话上次下载入队 id，供任务结束后重试 */
function readLastDownloadAssetIds(): string[] {
  try {
    const raw = sessionStorage.getItem(LAST_DOWNLOAD_IDS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0) : [];
  } catch {
    return [];
  }
}

/** 记下本次入队 id；finalize 后失败行不再带 download_status */
function rememberLastDownloadAssetIds(ids: string[]) {
  lastDownloadAssetIds.value = ids;
  try {
    sessionStorage.setItem(LAST_DOWNLOAD_IDS_KEY, JSON.stringify(ids));
  } catch {
    /* 隐私模式等写失败可忽略 */
  }
}

const deletingCloud = ref(false);
const deleteRunner = useIcloudCloudDeleteRunner();
/**
 * 底栏与任务绑定：进行中为 true；完成/失败结果也保持，直到用户关掉
 * @note 仅用户点底栏 × 或退出登录时清零
 */
const footerSessionActive = ref(false);

/**
 * 进程重启后 hydrate 到未完成任务时打开底栏
 * @note 回页不走这里：页面 keep-alive，进行中底栏关不掉，完成态关掉后也不该再被任务结果态拉开
 */
function syncIcloudFooterSessionWithJob() {
  if (deleteRunner.isRunning.value) {
    footerSessionActive.value = true;
    return;
  }
  if (isCataloging.value || isCatalogTask.value) return;
  if (!isSyncTask.value) return;
  if (starting.value || hasIncompleteTask.value) {
    footerSessionActive.value = true;
  }
}

/** 用户主动收起底栏结果态 */
function onDismissSyncFooter() {
  footerSessionActive.value = false;
  if (deleteRunner.phase.value === "done") deleteRunner.reset();
}
const cloudSelectedKeys = ref<string[]>([]);
/** 勾选 row 快照（按 id；vxe 虚拟滚动下 DOM 不全） */
const cloudSelectedRowsByKey = ref(new Map<string, CloudListDisplayRow>());

function clearCloudSelection() {
  cloudSelectedKeys.value = [];
  cloudSelectedRowsByKey.value = new Map();
}

/** 退出登录后清空抽屉内存列表；SQLite 注册表保留，重新登录后会 catalog 刷新 */
function clearCloudDrawerCache() {
  cloudRows.value = [];
  cloudTotal.value = 0;
  cloudSummary.value = null;
  loadingCloud.value = false;
  clearCloudSelection();
}

/** 从勾选中去掉指定 rowKey */
function removeCloudSelectionKeys(keys: string[]) {
  if (keys.length === 0) return;
  const drop = new Set(keys);
  cloudSelectedKeys.value = cloudSelectedKeys.value.filter(k => !drop.has(k));
  const nextMap = new Map(cloudSelectedRowsByKey.value);
  for (const key of drop) nextMap.delete(key);
  cloudSelectedRowsByKey.value = nextMap;
}

/** 用当前页最新行刷新已选快照（catalog 刷新后 cloudState 可能已变） */
function refreshSelectedRowsFromPage(rows: CloudListDisplayRow[]) {
  if (cloudSelectedRowsByKey.value.size === 0) return;
  const nextMap = new Map(cloudSelectedRowsByKey.value);
  for (const row of rows) {
    if (nextMap.has(row.rowKey)) nextMap.set(row.rowKey, row);
  }
  cloudSelectedRowsByKey.value = nextMap;
}

/** 跨页已勾选行（含他页快照）；缺快照的 key 忽略 */
function selectedCloudRows(): CloudListDisplayRow[] {
  return cloudSelectedKeys.value.map(key => cloudSelectedRowsByKey.value.get(key)).filter((row): row is CloudListDisplayRow => !!row);
}

const selectedCloudCount = computed(() => cloudSelectedKeys.value.length);

const canManageCloudSpace = computed(() => {
  if (!canManageCloudSpaceFromJob.value) return false;
  if (deleteRunner.isRunning.value) return false;
  if (starting.value) return false;
  return true;
});

/** 工具栏禁用提示（与既有任务互斥文案一致） */
const TASK_BUSY_HINT = "有任务进行中，请等待完成后再操作";

/** @returns 可继续操作时 true */
function guardCloudManageAction(): boolean {
  if (canManageCloudSpace.value) return true;
  $feedback.message.warning(TASK_BUSY_HINT);
  return false;
}

/** 待下载 / 下载失败：可进入批量下载 */
function isDownloadableCloudRow(row: CloudListDisplayRow): boolean {
  const state = cloudListDisplayState(row);
  return state === "cloud_only" || state === "download_failed";
}

/** 已下载到本地：可从 iCloud 移除 */
function isRemovableCloudRow(row: CloudListDisplayRow): boolean {
  return cloudListDisplayState(row) === "synced";
}

/** 列表常驻勾选：空闲时可勾待下载、失败或已下载；跳过项不可勾 */
function canSelectCloudRow(row: CloudListDisplayRow): boolean {
  if (!canManageCloudSpace.value) return false;
  if (cloudListDisplayState(row) === "sync_skipped") return false;
  return isDownloadableCloudRow(row) || isRemovableCloudRow(row);
}

function isCloudRowSelected(row: CloudListDisplayRow): boolean {
  return cloudSelectedKeys.value.includes(row.rowKey);
}

function toggleCloudRowSelect(row: CloudListDisplayRow) {
  if (!canSelectCloudRow(row)) return;
  const nextKeys = isCloudRowSelected(row) ? cloudSelectedKeys.value.filter(k => k !== row.rowKey) : [...cloudSelectedKeys.value, row.rowKey];
  const nextKeySet = new Set(nextKeys);
  const nextMap = new Map(cloudSelectedRowsByKey.value);
  for (const key of [...nextMap.keys()]) {
    if (!nextKeySet.has(key)) nextMap.delete(key);
  }
  if (nextKeySet.has(row.rowKey)) nextMap.set(row.rowKey, row);
  cloudSelectedKeys.value = nextKeys;
  cloudSelectedRowsByKey.value = nextMap;
}

/**
 * 勾选当前列表中全部可操作项（待下载 / 失败 / 已下载）
 */
function selectAllCloudRows() {
  const eligible = cloudRows.value.filter(canSelectCloudRow);
  if (eligible.length === 0) {
    $feedback.message.info("当前没有可勾选的项");
    return;
  }
  const nextMap = new Map<string, CloudListDisplayRow>();
  for (const row of eligible) {
    nextMap.set(row.rowKey, row);
  }
  cloudSelectedKeys.value = [...nextMap.keys()];
  cloudSelectedRowsByKey.value = nextMap;
}

/** 灯箱当前下标；null 为关闭 */
const previewIndex = ref<number | null>(null);

/** 打开当前行原图灯箱；列表本身不拉图 */
function openCloudPreview(row: CloudListDisplayRow) {
  const idx = cloudRows.value.findIndex(r => r.rowKey === row.rowKey);
  if (idx < 0) return;
  previewIndex.value = idx;
}

function closeCloudPreview() {
  previewIndex.value = null;
}

/** 点行或 checkbox 切换勾选；查看按钮单独开灯箱 */
function onCloudCellClick(row: CloudListDisplayRow) {
  if (!canManageCloudSpace.value) return;
  if (!canSelectCloudRow(row)) {
    const skipHint = cloudListDisplayState(row) === "sync_skipped" ? "已标记跳过下载，不可勾选" : "";
    $feedback.message.info(skipHint || "仅待下载、下载失败或已下载到本地的项可勾选");
    return;
  }
  toggleCloudRowSelect(row);
}

const cloudTableWrapRef = ref<HTMLElement | null>(null);
/** 列表头部在 vxe-grid top 插槽内；加载遮罩按它的高度只盖表格区域 */
const cloudToolbarRef = ref<HTMLElement | null>(null);
const { height: cloudToolbarHeight } = useElementSize(cloudToolbarRef);
/** 遮罩从列表头部下方（含 16px 间距）开始，只盖表格 */
const cloudLoadingTop = computed(() => Math.ceil(cloudToolbarHeight.value) + 16 + "px");
const cloudTableRef = ref<VxeGridInstance<CloudListDisplayRow> | null>(null);
const { height: cloudTableWrapHeight } = useElementSize(cloudTableWrapRef);
/** vxe 百分比高度依赖父节点实高；抽屉里用 wrap 实测像素，避免 spin/百分比把表体压扁 */
const cloudTableHeight = computed(() => Math.max(0, Math.floor(cloudTableWrapHeight.value)));

/** catalog/首屏数据就绪后滚回顶，避免刷新后停在旧偏移 */
function scrollCloudGridToTop() {
  void cloudTableRef.value?.clearScroll();
}

async function syncCloudGridViewport() {
  await nextTick();
  await cloudTableRef.value?.recalculate();
  scrollCloudGridToTop();
}

watch(isCataloging, (cur, prev) => {
  if (cur && !prev) void syncCloudGridViewport();
  else if (prev && !cur) void syncCloudGridViewport();
});

watch(loadingCloud, (cur, prev) => {
  if (cur && !prev) void syncCloudGridViewport();
});

watch(cloudTableHeight, h => {
  if (h > 0) void cloudTableRef.value?.recalculate();
});

function cloudRowClassName({ row }: { row: CloudListDisplayRow }): string {
  return isCloudRowSelected(row) ? "is-cloud-selected" : "";
}

const onCloudTableCellClick: VxeTableEvents.CellClick<CloudListDisplayRow> = ({ row, column }) => {
  if (column.field === "action" || column.type === "checkbox") return;
  onCloudCellClick(row);
};

/** 把勾选 key 同步到 vxe checkbox；程序写入期间忽略 checkbox 事件 */
let syncingCloudCheckbox = false;

/**
 * 按 cloudSelectedKeys 重写表格勾选
 * @note 点行/全选按钮也会改 key，必须回写避免 checkbox 与行高亮各走一套
 */
async function syncCloudCheckboxRows() {
  const table = cloudTableRef.value;
  if (!table) return;
  syncingCloudCheckbox = true;
  try {
    await table.clearCheckboxRow();
    if (cloudSelectedKeys.value.length > 0) await table.setCheckboxRowKey(cloudSelectedKeys.value, true);
  } finally {
    syncingCloudCheckbox = false;
  }
}

watch(
  () => [cloudRows.value, cloudSelectedKeys.value.join("|"), cloudTableHeight.value] as const,
  () => {
    void nextTick(() => syncCloudCheckboxRows());
  }
);

/** 行 checkbox：不可选项回写禁用态；可选项与点行同一套 toggle */
const onCloudCheckboxChange: VxeTableEvents.CheckboxChange<CloudListDisplayRow> = ({ row, checked }) => {
  if (syncingCloudCheckbox) return;
  if (!canSelectCloudRow(row)) {
    void nextTick(() => syncCloudCheckboxRows());
    return;
  }
  if (isCloudRowSelected(row) === checked) return;
  toggleCloudRowSelect(row);
};

/**
 * 表头全选：勾上当前列表可选项；取消则清空勾选
 * @note 无可选项时 selectAll 只提示不改 key，必须回写表头，避免停在勾上
 */
const onCloudCheckboxAll: VxeTableEvents.CheckboxAll<CloudListDisplayRow> = ({ checked }) => {
  if (syncingCloudCheckbox) return;
  if (checked) selectAllCloudRows();
  else clearCloudSelection();
  void nextTick(() => syncCloudCheckboxRows());
};

/** 近一年保护、跳过下载等不可勾行禁用 checkbox */
function cloudCheckboxCheckMethod({ row }: { row: CloudListDisplayRow }): boolean {
  return canSelectCloudRow(row);
}

/** 表格 checkbox 展示配置；勾选真相仍在 cloudSelectedKeys */
const cloudCheckboxConfig = { highlight: true, checkMethod: cloudCheckboxCheckMethod };

/**
 * 云列表列配置
 * @note vxe-grid 不接管 vxe-column 子节点，列改为配置声明，单元格内容走命名插槽
 */
const cloudGridColumns = computed<VxeGridPropTypes.Columns<CloudListDisplayRow>>(() => {
  const columns: VxeGridPropTypes.Columns<CloudListDisplayRow> = [{ type: "checkbox", width: 48, align: "center", headerAlign: "center" }];
  columns.push(
    { field: "displayFilename", title: "名称", minWidth: 140, slots: { default: "cloudFilename" } },
    { field: "catalogScope", title: "来源", width: 88, slots: { default: "cloudScope" } },
    { field: "mediaKind", title: "类型", width: 72, slots: { default: "cloudKind" } },
    { field: "captureAt", title: "拍摄时间", width: 144, slots: { default: "cloudCaptureAt" } },
    { field: "displayStateLabel", title: "状态", width: 96, slots: { default: "cloudState" } },
    { field: "action", title: "操作", width: 72, align: "center", headerAlign: "center", slots: { default: "cloudAction" } }
  );
  return columns;
});

function cloudRowTitle(row: CloudListDisplayRow): string {
  return [row.displayFilename, `${formatSortKeyTime(row.captureAt ?? row.sortKey)} · ${row.displayStateLabel}`, cloudStateTooltip(row)]
    .filter(Boolean)
    .join("\n");
}

function cloudKindLabel(row: CloudListDisplayRow): string {
  if (row.mediaKind === "video") return "视频";
  if (row.mediaKind === "live") return "实况";
  return "图片";
}

/** 来源列：图库 / 隐藏 / 共享；他人贡献的共享项显示「他人共享」 */
function cloudScopeLabel(row: CloudListDisplayRow): string {
  if (row.skipReason === ICLOUD_SKIP_REASON_SHARED_OTHER_CONTRIBUTOR) return "他人共享";
  if (row.isHidden) return "隐藏";
  if (row.isShared) return "共享";
  return "图库";
}

/** 来源列悬停说明 */
function cloudScopeTitle(row: CloudListDisplayRow): string {
  if (row.skipReason === ICLOUD_SKIP_REASON_SHARED_OTHER_CONTRIBUTOR) {
    return "共享图库中由他人添加；已开启「仅下载本人贡献」，不会入队下载";
  }
  if (row.isHidden) return "iCloud 隐藏相册";
  if (row.isShared) return "iCloud 共享图库";
  return "iCloud 个人图库";
}

/** 工具栏：目录 lastCatalogAt 展示（catalog 进行中则覆盖为进行中文案） */
const cloudToolbarCatalogHint = computed(() => {
  if (isCataloging.value || refreshingCatalog.value) return "目录刷新中…";
  const at = cloudSummary.value?.lastCatalogAt;
  if (at == null || at <= 0) return "目录尚未刷新";
  // Rust 侧为 Unix 秒；兼容误传毫秒
  const d = at > 1e12 ? dayjs(at) : dayjs.unix(at);
  return d.isValid() ? `最近刷新于 ${d.format("YYYY-MM-DD HH:mm")}` : "目录尚未刷新";
});

/** 工具栏：当前筛选下列表条数 */
const cloudToolbarCountHint = computed(() => {
  if (cloudTotal.value <= 0) return "";
  return `共 ${cloudTotal.value} 条`;
});

function onRefreshCatalogClick() {
  if (!guardCloudManageAction()) return;
  scrollCloudGridToTop();
  void onRefreshCatalog();
}

/** 有可下载数据时才显示「开始同步」；数量取账号汇总，不受当前筛选影响 */
const downloadableCount = computed(() => cloudSummary.value?.cloudOnly ?? 0);
const showStartSync = computed(() => downloadableCount.value > 0);

/**
 * 拉取当前账号全部待下载 assetId，供开始同步后的失败重试
 * @note 不带文件名/日期筛选，与全量入队口径一致
 */
async function collectAccountDownloadableIds(): Promise<string[]> {
  const ids: string[] = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const list = await loadIcloudSyncCloudList({
      offset,
      limit: CLOUD_META_CHUNK,
      cloudState: "cloud_only",
      checkLocalFile: false
    });
    total = list.total;
    ids.push(...list.items.map(item => item.assetId));
    if (list.items.length === 0) break;
    offset += list.items.length;
    if (offset > 100_000) break;
  }
  return ids;
}

/** 开始同步：确认后下载当前账号全部可下载项 */
async function onStartSyncClick() {
  if (!guardCloudManageAction()) return;
  if (downloadableCount.value <= 0) {
    $feedback.message.warning("当前没有可下载的内容");
    return;
  }
  try {
    await $feedback.confirm(`将下载当前账号全部 ${downloadableCount.value} 项可下载内容，不受当前筛选和勾选影响。`, {
      title: "开始同步",
      okText: "开始同步",
      okType: "primary"
    });
  } catch {
    return;
  }
  let ids: string[] = [];
  try {
    ids = await collectAccountDownloadableIds();
  } catch {
    /* 收集失败仍走全量入队；重试名单可在下次勾选下载时再记 */
  }
  const ok = await onStartAll();
  if (ok) {
    if (ids.length > 0) rememberLastDownloadAssetIds(ids);
    footerSessionActive.value = true;
    clearCloudSelection();
    void refreshCloudAssets();
  }
}

/** 批量下载：只处理勾选里的待下载 / 失败项 */
async function onBatchDownloadClick() {
  if (!guardCloudManageAction()) return;
  if (selectedCloudCount.value === 0) {
    $feedback.message.warning("请先勾选要下载的照片");
    return;
  }
  const selected = selectedCloudRows();
  const eligible = selected.filter(isDownloadableCloudRow);
  if (eligible.length === 0) {
    $feedback.message.warning("当前勾选里没有可下载项");
    return;
  }
  const skipped = selected.length - eligible.length;
  if (skipped > 0) {
    $feedback.message.info(`已跳过 ${skipped} 项不可下载的勾选`);
  }
  const ids = eligible.map(r => r.assetId);
  const keys = eligible.map(r => r.rowKey);
  const ok = await onStartSelected(ids);
  if (ok) {
    rememberLastDownloadAssetIds(ids);
    footerSessionActive.value = true;
    removeCloudSelectionKeys(keys);
    void refreshCloudAssets();
  }
}

/** 批量移除：只处理勾选里已下载到本地的项 */
function onBatchDeleteClick() {
  if (!guardCloudManageAction()) return;
  if (selectedCloudCount.value === 0) {
    $feedback.message.warning("请先勾选要从 iCloud 移除的照片（须已下载到本地）");
    return;
  }
  const selected = selectedCloudRows();
  const eligible = selected.filter(isRemovableCloudRow);
  if (eligible.length === 0) {
    $feedback.message.warning("当前勾选里没有可移除项（须已下载到本地）");
    return;
  }
  const skipped = selected.length - eligible.length;
  if (skipped > 0) {
    $feedback.message.info(`已跳过 ${skipped} 项不可移除的勾选`);
  }
  confirmDeleteCloud();
}

/**
 * 展示 catalog 时间键（Library=拍摄时间；Recents=加入时间）
 * @param sortKey ISO8601 或可被 dayjs 解析的字符串
 */
function formatSortKeyTime(sortKey: string | undefined | null): string {
  const raw = (sortKey ?? "").trim();
  if (!raw) return "—";
  const d = dayjs(raw);
  return d.isValid() ? d.format("YYYY-MM-DD HH:mm") : raw;
}

function toDisplayRow(row: IcloudSyncCloudListRow): CloudListDisplayRow {
  const displayRow: IcloudSyncCloudListRow = { ...row, rowKey: row.assetId };
  const state = cloudListDisplayState(displayRow);
  return {
    ...displayRow,
    displayFilename: cloudListDisplayFilename(displayRow),
    displayStateLabel: cloudStateLabel(state),
    displayStateTagColor: cloudStateTagColor(state),
    isHidden: row.catalogScope === "hidden",
    isShared: row.catalogScope === "shared"
  };
}

/**
 * 拉取当前筛选下全量轻量元数据（跳过 is_file；分片直至完备）
 */
async function fetchAllCloudMeta(): Promise<CloudListDisplayRow[]> {
  const acc: CloudListDisplayRow[] = [];
  let offset = 0;
  let total = Number.POSITIVE_INFINITY;
  while (offset < total) {
    const list = await loadIcloudSyncCloudList({
      offset,
      limit: CLOUD_META_CHUNK,
      cloudState: "all",
      filenameKeyword: filenameKeywordApplied.value,
      checkLocalFile: false
    });
    total = list.total;
    acc.push(...list.items.map(toDisplayRow));
    if (list.items.length === 0) break;
    offset += list.items.length;
    if (offset > 100_000) break;
  }
  return acc;
}

/**
 * 刷新云列表（全量轻量元数据 → vxe-table）
 * @param silent 进度回写：不亮 loading，避免蒙层闪空
 */
async function refreshCloudAssets(opts?: { silent?: boolean }) {
  if (!isLoggedIn.value) return;
  const silent = opts?.silent === true;
  if (!silent) {
    scrollCloudGridToTop();
    loadingCloud.value = true;
  }
  try {
    const summary = await getIcloudSyncCloudStateSummary();
    cloudSummary.value = summary;
    let rows = await fetchAllCloudMeta();
    const cutoff = captureBeforeDate.value;
    // 浏览与批量操作共用同一时间筛；无法解析拍摄/排序时间的项在筛选开启时排除
    if (cutoff) {
      rows = rows.filter(row => isIcloudCaptureBeforeDay(row, cutoff.valueOf()));
    }
    cloudRows.value = rows;
    cloudTotal.value = rows.length;
    refreshSelectedRowsFromPage(cloudRows.value);
  } catch (e) {
    if (!silent) await reportBusinessError(e);
  } finally {
    if (!silent) loadingCloud.value = false;
  }
}

/** 抽屉打开且已登录时刷新列表 */
function refreshCloudIfVisible(opts?: { silent?: boolean }) {
  if (!pageVisible.value || !isLoggedIn.value) return;
  void refreshCloudAssets(opts);
}

/**
 * 抽屉打开时自动 catalog（仅 diff 落库，不下载）
 * @note 重新登录后本次必刷一次；否则仅 total=0 或尚无 lastCatalogAt 时触发
 */
async function maybeAutoRefreshCatalogIfNeeded() {
  if (!pageVisible.value || !isLoggedIn.value || !canManageCloudSpace.value) return;
  if (refreshingCatalog.value || isCataloging.value) return;
  const forceAfterLogin = takeCatalogRefreshAfterLogin();
  if (!forceAfterLogin) {
    const s = cloudSummary.value;
    const neverCataloged = s?.lastCatalogAt == null;
    const emptyRegistry = (s?.total ?? 0) === 0;
    if (!neverCataloged && !emptyRegistry) return;
  }
  await onRefreshCatalog();
}

/**
 * 进入主页：先读本地列表，必要时自动拉 iCloud 目录
 * @param silent 回页补数：不亮 loading、不滚回顶部，保住 keep-alive 现场
 */
async function bootstrapCloudDrawer(opts?: { silent?: boolean }) {
  if (!pageVisible.value || !isLoggedIn.value) return;
  await refreshCloudAssets(opts);
  await maybeAutoRefreshCatalogIfNeeded();
}

/** iCloud 移除说明：本地保留 + 最近删除（Modal 与提示共用） */
const ICLOUD_REMOVE_HINT =
  "只删除 iCloud 上的副本，电脑里的文件会保留。照片会先进入 iCloud「最近删除」，通常约 30 天后才彻底释放空间；此期间可在 iPhone 或 iCloud.com 恢复。";

/** 删云确认：1.5s 冷却后才可点确认（设计 §安全） */
async function openDeleteConfirmModal(opts: { title: string; content: string; onConfirm: () => Promise<void> }) {
  try {
    await $feedback.confirm(opts.content, {
      title: opts.title,
      okText: "确认从 iCloud 移除",
      cooldownMs: 1500
    });
  } catch {
    return;
  }
  try {
    await opts.onConfirm();
  } catch {
    /* 结果由 onConfirm 自行展示；此处吞掉避免未处理 rejection */
  }
}

/** 从 iCloud 移除所选（一次性；本机保留）；确认后交给进度弹窗执行 */
function confirmDeleteCloud() {
  if (!guardCloudManageAction()) return;
  const selected = selectedCloudRows().filter(isRemovableCloudRow);
  if (selected.length === 0) {
    $feedback.message.warning("请先勾选要从 iCloud 移除的照片（须已下载到本地）");
    return;
  }

  openDeleteConfirmModal({
    title: `从 iCloud 移除所选 ${selected.length} 项？`,
    content: ICLOUD_REMOVE_HINT,
    onConfirm: async () => {
      if (deletingCloud.value || deleteRunner.isRunning.value) return;
      deletingCloud.value = true;
      footerSessionActive.value = true;
      const items = cloudListRowsToAssetItems(selected);
      await deleteRunner.start(
        {
          progressEvent: ICLOUD_SYNC_CLOUD_DELETE_PROGRESS_EVENT,
          items,
          deleteFn: runIcloudCloudDelete,
          formatError: formatIcloudSyncError,
          isAuthFailure: isIcloudSessionAuthFailure,
          onAuthFailure: reportBusinessError,
          warnOnNoDeletable: true,
          connectingTip: "正在校验并连接 iCloud…",
          runningHeadline: "正在从 iCloud 移除…"
        },
        keepIds => void onCloudDeleteFinished(keepIds)
      );
    }
  });
}

/** 适配共享删云弹窗的归一化结果 */
async function runIcloudCloudDelete(items: { assetId: string }[]): Promise<CloudSyncDeleteNormalizedResult> {
  const res = await deleteIcloudSyncAssets(items as IcloudSyncDeleteAssetItem[]);
  return {
    deleted: res.deleted,
    failed: res.failed,
    message: res.message,
    failedAssetIds: res.failedAssetIds,
    rejected: res.rejected,
    rejectedLocalMissing: res.rejectedLocalMissing,
    rejectedMissingCpl: res.rejectedMissingCpl,
    rejectedAssetIds: res.rejectedAssetIds
  };
}

/** 删云结束：只保留未移除成功项的勾选（rowKey 即 assetId），再刷新列表 */
async function onCloudDeleteFinished(keepAssetIds: string[]) {
  const keep = new Set(keepAssetIds);
  const nextMap = new Map<string, CloudListDisplayRow>();
  for (const [key, row] of cloudSelectedRowsByKey.value) {
    if (keep.has(row.assetId)) nextMap.set(key, row);
  }
  cloudSelectedKeys.value = [...nextMap.keys()];
  cloudSelectedRowsByKey.value = nextMap;
  try {
    await refreshCloudAssets();
  } finally {
    deletingCloud.value = false;
  }
}

const cloudGridEmptyHint = computed(() => {
  if (isCataloging.value || refreshingCatalog.value) {
    return "正在从 iCloud 拉取图库列表…";
  }
  if (cloudSummary.value?.lastCatalogAt == null && cloudTotal.value === 0) {
    return "尚未拉取 iCloud 图库；可点右上角刷新，或等待自动更新";
  }
  if (filenameKeywordApplied.value) {
    return `没有匹配「${filenameKeywordApplied.value}」的文件`;
  }
  if (captureBeforeDate.value) {
    return `没有早于 ${captureBeforeDate.value.format("YYYY-MM-DD")} 的内容`;
  }
  return "当前筛选下暂无内容";
});

const applyFilenameSearch = useDebounceFn(() => {
  filenameKeywordApplied.value = filenameKeyword.value.trim();
  void refreshCloudAssets();
}, 300);

watch(filenameKeyword, () => {
  applyFilenameSearch();
});

watch(captureBeforeDate, () => {
  void refreshCloudAssets();
});

/**
 * 重试上次下载里尚未落地的项
 * @note 任务 finalize 后失败行的 download_status 会清空，所以不能靠列表失败态，只能按上次入队 id 再入队
 */
async function onRetryFailedDownloads() {
  if (!guardCloudManageAction()) return;
  const ids = lastDownloadAssetIds.value;
  if (ids.length === 0) {
    $feedback.message.warning("没有可重试的失败项；失败项已回到待下载，可重新勾选后下载");
    return;
  }
  const ok = await onStartSelected(ids);
  if (ok) {
    footerSessionActive.value = true;
    void refreshCloudAssets();
  }
}

watch(isLoggedIn, loggedIn => {
  if (!loggedIn) {
    footerSessionActive.value = false;
    deleteRunner.reset();
    clearCloudDrawerCache();
    return;
  }
  void bootstrapCloudDrawer();
});

watch([hasIncompleteTask, starting, () => deleteRunner.isRunning.value], () => syncIcloudFooterSessionWithJob());

/** catalog / 完成等态变更：静默回写角标，不打断浏览 */
watch(cloudStateTick, () => refreshCloudIfVisible({ silent: true }));

/** 下载中 progress：静默刷新态，禁止 loading 蒙层整表闪 */
const throttledRefreshOnDownload = useThrottleFn(() => refreshCloudIfVisible({ silent: true }), 1200, true, true);
watch(downloadProgressTick, throttledRefreshOnDownload);

/** 退出登录前确认；取消则保持登录 */
async function onLogout() {
  if (loggingOut.value) return;
  try {
    await $feedback.confirm("退出后需要重新登录 Apple ID 才能继续同步。已下载的文件和下载进度会保留。", {
      title: "退出登录？",
      okText: "退出"
    });
  } catch {
    return;
  }
  loggingOut.value = true;
  try {
    await onLogoutAccount();
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    loggingOut.value = false;
  }
}

async function loadRootDir() {
  if (!isTauri()) {
    rootDir.value = "";
    return;
  }
  try {
    const settings = await getAlbumSettings();
    rootDir.value = settings.rootDir?.trim() ?? "";
  } catch {
    rootDir.value = "";
  }
}

async function openAlbumSettingsFromEmpty() {
  openCsSettings({
    onSaved: async () => {
      await loadRootDir();
      if (rootDir.value && isLoggedIn.value) {
        void bootstrapCloudDrawer();
      }
    }
  });
}

/** 首启直接选保存目录；选好后本页继续登录下载 */
async function pickAlbumRootFromEmpty() {
  if (!isTauri()) {
    await openAlbumSettingsFromEmpty();
    return;
  }
  try {
    const selected = await open({ directory: true, multiple: false, title: "选择保存目录" });
    if (typeof selected !== "string" || !selected.trim()) return;
    await saveAlbumSettings({ rootDir: selected.trim() });
    await loadRootDir();
    if (rootDir.value && isLoggedIn.value) {
      void bootstrapCloudDrawer();
    }
  } catch (e) {
    $feedback.message.error(formatUserFacingError(e, "保存目录失败"));
  }
}

function goLocalAlbum() {
  void router.push("/album/gallery");
}

/** 同步开关保存后按新 Hidden / 共享范围重拉目录 */
async function onSyncSettingsSaved() {
  if (!isLoggedIn.value) return;
  await onRefreshCatalog();
}

/**
 * 进入 / 回到本页：刷账号展示，必要时拉列表；底栏显隐跟 keep-alive 现场，不在回页时重算
 * @param opts.silent 回页为 true，列表静默补数
 */
function activatePage(opts?: { silent?: boolean }) {
  pageVisible.value = true;
  void refreshAccountSettings();
  if (rootDir.value) {
    void bootstrapCloudDrawer(opts);
  }
}

/** 首次挂载完成前，onActivated 不重复激活（keep-alive 首次进入会先 mounted 再 activated） */
const icloudPageReady = ref(false);

onMounted(async () => {
  try {
    if (isTauri()) {
      await Promise.all([hydrateFromStorage(), loadRootDir()]);
    }
  } finally {
    bootstrapping.value = false;
  }
  // 首次进入才按 hydrate 到的未完成任务打开底栏；之后 keep-alive 回页保持现场
  syncIcloudFooterSessionWithJob();
  activatePage();
  icloudPageReady.value = true;
});

onActivated(() => {
  if (!icloudPageReady.value) return;
  void loadRootDir().then(() => activatePage({ silent: true }));
});

onDeactivated(() => {
  pageVisible.value = false;
});
</script>

<template>
  <div class="icloud-page">
    <div v-if="bootstrapping" class="state-panel state-loading">
      <a-spin size="large" />
      <p class="state-loading-tip">加载中...</p>
    </div>

    <a-result v-else-if="!rootDir" status="info" title="先选保存目录" class="state-panel">
      <template #subTitle>照片会保存到这个目录下的 iCloudSync。选好后在本页登录 iCloud 即可下载。</template>
      <template #extra>
        <a-button type="primary" @click="pickAlbumRootFromEmpty">选择保存目录</a-button>
      </template>
    </a-result>

    <div v-else class="icloud-page-body">
      <header class="icloud-page-header">
        <div class="icloud-page-title-wrap">
          <h1 class="icloud-page-title">iCloud 下载</h1>
          <p v-if="isLoggedIn" class="icloud-page-account">
            当前登录：<span>{{ maskedCurrentAppleId }}</span>
            <a-button type="link" size="small" danger :loading="loggingOut" @click="onLogout">退出</a-button>
          </p>
        </div>
        <a-space v-if="isLoggedIn">
          <a-button @click="syncSettingsOpen = true">同步设置</a-button>
          <a-button type="default" @click="goLocalAlbum">浏览照片</a-button>
        </a-space>
      </header>

      <div class="drawer-body" :class="{ 'is-auth': !isLoggedIn }">
        <IcloudSyncAuthPanel v-if="!isLoggedIn" :active="!isLoggedIn" @logged-in="onLoggedIn" />

        <template v-else>
          <div ref="cloudTableWrapRef" class="cloud-grid-wrap" :aria-busy="loadingCloud || isCataloging">
            <vxe-grid
              v-if="cloudTableHeight > 0"
              ref="cloudTableRef"
              class="cloud-vxe-table"
              :columns="cloudGridColumns"
              :height="cloudTableHeight"
              :data="cloudRows"
              :row-config="{ keyField: 'rowKey', isHover: true, height: 48 }"
              :cell-config="{ height: 48 }"
              :row-class-name="cloudRowClassName"
              :virtual-y-config="{ enabled: true, gt: 60 }"
              :checkbox-config="cloudCheckboxConfig"
              :empty-text="cloudGridEmptyHint"
              @cell-click="onCloudTableCellClick"
              @checkbox-change="onCloudCheckboxChange"
              @checkbox-all="onCloudCheckboxAll"
            >
              <template #top>
                <div ref="cloudToolbarRef" class="cloud-toolbar">
                  <div class="toolbar-actions">
                    <div class="toolbar-left">
                      <a-tooltip
                        v-if="showStartSync"
                        v-bind="!canManageCloudSpace ? { title: TASK_BUSY_HINT } : { title: '下载当前账号全部可下载项' }"
                        placement="bottom"
                      >
                        <a-button type="primary" :loading="starting" :disabled="!canManageCloudSpace" @click="onStartSyncClick">开始同步</a-button>
                      </a-tooltip>
                      <a-tooltip v-bind="!canManageCloudSpace ? { title: TASK_BUSY_HINT } : { title: '下载已勾选的待下载项' }" placement="bottom">
                        <a-button :loading="starting" :disabled="!canManageCloudSpace" @click="onBatchDownloadClick">批量下载</a-button>
                      </a-tooltip>
                      <a-tooltip
                        v-bind="!canManageCloudSpace ? { title: TASK_BUSY_HINT } : { title: '从 iCloud 移除已勾选且已下载到本地的项' }"
                        placement="bottom"
                      >
                        <a-button danger :loading="deletingCloud" :disabled="!canManageCloudSpace" @click="onBatchDeleteClick">批量移除</a-button>
                      </a-tooltip>
                    </div>
                    <div class="toolbar-right">
                      <a-date-picker
                        v-model:value="captureBeforeDate"
                        allow-clear
                        placeholder="早于该日"
                        class="toolbar-capture-before"
                        :presets="captureBeforePresets"
                      />
                      <a-input-search v-model:value="filenameKeyword" allow-clear placeholder="搜索文件名" class="toolbar-filename-search" />
                      <p class="toolbar-meta">
                        <span>{{ cloudToolbarCatalogHint }}</span>
                        <template v-if="cloudToolbarCountHint">
                          <span class="toolbar-meta-sep">·</span>
                          <span>{{ cloudToolbarCountHint }}</span>
                        </template>
                      </p>
                      <a-button
                        shape="circle"
                        :loading="refreshingCatalog"
                        :disabled="!canManageCloudSpace"
                        :title="canManageCloudSpace ? '' : TASK_BUSY_HINT"
                        @click="onRefreshCatalogClick()"
                      >
                        <template #icon>
                          <CcIconifyIcon icon="ant-design:reload-outlined" width="16px" height="16px" />
                        </template>
                      </a-button>
                    </div>
                  </div>
                </div>
              </template>
              <template #cloudFilename="{ row }">
                <span :title="cloudRowTitle(row)">{{ row.displayFilename }}</span>
              </template>
              <template #cloudScope="{ row }">
                <span :title="cloudScopeTitle(row)">{{ cloudScopeLabel(row) }}</span>
              </template>
              <template #cloudKind="{ row }">
                {{ cloudKindLabel(row) }}
              </template>
              <template #cloudCaptureAt="{ row }">
                {{ formatSortKeyTime(row.captureAt ?? row.sortKey) }}
              </template>
              <template #cloudState="{ row }">
                <a-tag :color="row.displayStateTagColor" :bordered="false">{{ row.displayStateLabel }}</a-tag>
              </template>
              <template #cloudAction="{ row }">
                <a-button type="link" size="small" @click.stop="openCloudPreview(row)">查看</a-button>
              </template>
              <template #empty>
                <a-empty :description="cloudGridEmptyHint" :image="false" />
              </template>
            </vxe-grid>
            <div v-if="loadingCloud || isCataloging" class="cloud-grid-loading" :style="{ top: cloudLoadingTop }">
              <a-spin :tip="isCataloging ? '正在拉取 iCloud 图库…' : '正在加载列表…'" />
            </div>
          </div>

          <IcloudSyncFooter :session-active="footerSessionActive" @dismiss="onDismissSyncFooter" @retry-failed="onRetryFailedDownloads" />
        </template>
      </div>
      <IcloudOriginalViewer
        v-if="previewIndex != null"
        :rows="cloudRows"
        :index="previewIndex"
        @close="closeCloudPreview"
        @update:index="previewIndex = $event"
      />
      <IcloudSyncSettingsModal v-model:open="syncSettingsOpen" @saved="onSyncSettingsSaved" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.icloud-page {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  box-sizing: border-box;
  background: var(--fill-color);
  color: var(--color-text);
}
.icloud-page-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  min-height: 0;
}
.icloud-page-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-shrink: 0;
  padding: 12px 16px 16px;
}
.icloud-page-title-wrap {
  min-width: 0;
}
.icloud-page-title {
  margin: 0;
  font-size: 18px;
  font-weight: 600;
  line-height: 1.3;
}
.icloud-page-account {
  margin: 4px 0 0;
  font-size: 13px;
  color: var(--color-text-secondary);
  display: flex;
  align-items: center;
  gap: 4px;
  flex-wrap: wrap;
  span {
    color: var(--color-primary);
  }
}
.state-panel {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  height: 100%;
  min-height: 0;
}
.state-loading {
  gap: 12px;
}
.state-loading-tip {
  margin: 0;
  color: var(--color-text-secondary);
}
.drawer-body {
  display: flex;
  flex-direction: column;
  flex: 1 1 0;
  height: auto;
  min-height: 0;
  overflow: hidden;
  gap: 16px;
}
.drawer-body.is-auth {
  justify-content: center;
}
.cloud-toolbar {
  flex-shrink: 0;
  padding: 8px 12px;
}
.toolbar-actions {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.toolbar-left,
.toolbar-right {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.toolbar-meta {
  margin: 0;
  max-width: min(480px, 52vw);
  font-size: 12px;
  line-height: 1.4;
  color: var(--color-text-tertiary);
  text-align: right;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.toolbar-meta-sep {
  margin: 0 4px;
  opacity: 0.65;
}
.toolbar-capture-before {
  width: 148px;
}
.toolbar-filename-search {
  width: 200px;
}
.cloud-grid-wrap {
  flex: 1 1 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  position: relative;
  overflow: hidden;
  user-select: none;
}
.cloud-vxe-table {
  flex: 1 1 0;
  min-height: 0;
  width: 100%;
}
.cloud-grid-loading {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  align-items: center;
  justify-content: center;
  background: var(--color-bg-mask);
}
</style>
