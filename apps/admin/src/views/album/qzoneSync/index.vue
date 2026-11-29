<!--
  QQ 空间同步模块入口（原 QzoneSyncFab）
  职责：扫码登录、左相册/右缩略图；意图先行（批量下载/移除）；忙时底栏；FAB 进度
  主流程：hydrate → FAB → 工具栏（全部下载 / 批量下载 / 批量移除）→ 宫格；
  意图：点功能 → 筛态 → 勾选/框选 → 再点执行；成功不自动退出；其它意图按钮禁用须先取消
  保留：下载本相册 / 上传到本相册（QQ 产品差异）
  @note 同步抽屉不提供灯箱（非大图且无完整视频能力）；预览请用本地相册
-->
<script setup lang="ts">
import {
  deleteQzonePhotos,
  getQzoneAuthState,
  isQzoneAuthExpiredError,
  getQzoneAlbumCloudStates,
  listQzoneAlbums,
  listQzonePhotos,
  logoutQzone,
  pollQzoneQrLogin,
  startQzoneQrLogin,
  uploadQzonePhotos,
  QZONE_CLOUD_DELETE_PROGRESS_EVENT,
  type QzoneAlbumSummary,
  type QzoneDeletePhotoItem,
  type QzonePhotoView,
  type QzoneQrStatus
} from "@/api/qzoneSync";
import SyncFabWave from "../cloudSync/components/SyncFabWave.vue";
import ProtocolLazyThumb from "../cloudSync/components/ProtocolLazyThumb.vue";
import QzoneSyncFooter from "./components/QzoneSyncFooter.vue";
import SyncFabShell from "../cloudSync/components/SyncFabShell.vue";
import type { CloudSyncDeleteNormalizedResult } from "../cloudSync/cloudSyncDelete";
import { useQzoneCloudDeleteRunner } from "../cloudSync/useCloudSyncDeleteRunner";
import { useCloudSyncIntent } from "../cloudSync/useCloudSyncIntent";
import { cloudStateLabel, cloudStateTagColor } from "../cloudSync/cloudSyncStateDisplay";
import { hitTestMarqueeKeys, MIN_MARQUEE_PX, useMarqueeDrag } from "../useMarqueeDrag";
import { useQzoneSyncJob, type UseQzoneSyncJobOptions } from "./useQzoneSyncJob";
import $feedback from "@/utils/feedback";
import { isTauri } from "@/utils/tauri";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { useThrottleFn } from "@vueuse/core";
import dayjs from "dayjs";

defineOptions({ name: "AlbumQzoneSync" });

const UNKNOWN_DAY = "__unknown__";

/** 工具栏禁用提示（与 useCloudSyncIntent 默认文案一致） */
const TASK_BUSY_HINT = "有任务进行中，请等待完成后再操作";

const drawerOpen = ref(false);
const loggedIn = ref(false);
const uin = ref("");

const qrImage = ref("");
const qrLoading = ref(false);
const qrStatus = ref<QzoneQrStatus | "idle">("idle");
const qrMessage = ref("");
let qrPollTimer: ReturnType<typeof setInterval> | undefined;

const albums = ref<QzoneAlbumSummary[]>([]);
const albumsLoading = ref(false);
const refreshingCatalog = ref(false);
const albumPaneRef = ref<HTMLElement | null>(null);
const activeAlbumId = ref("");
const photos = ref<QzonePhotoView[]>([]);
const photosLoading = ref(false);
const photoScrollRef = ref<HTMLElement | null>(null);

const selectedIds = ref<Set<string>>(new Set());
const deletingCloud = ref(false);
const deleteRunner = useQzoneCloudDeleteRunner();
/** 底栏与任务绑定；关抽屉不收起 */
const footerSessionActive = ref(false);

function syncQzoneFooterSessionWithJob() {
  if (deleteRunner.isRunning.value || deleteRunner.showFooter.value) {
    footerSessionActive.value = true;
    return;
  }
  const status = job.value.status;
  if (starting.value || status === "downloading" || status === "paused" || status === "done" || status === "failed") {
    footerSessionActive.value = true;
  }
}
const uploadingAlbum = ref(false);

const qzoneJobHooks: UseQzoneSyncJobOptions = {};
const {
  job,
  busy,
  starting,
  fabState,
  showFabProgress,
  fabIconName,
  refreshJob,
  startSyncAll,
  startSyncAlbum,
  startSyncBatch,
  hydrateJobFromTauri
} = useQzoneSyncJob(qzoneJobHooks);

const canManageCloudSpace = computed(() => {
  if (busy.value) return false;
  if (deleteRunner.isRunning.value) return false;
  if (starting.value) return false;
  return true;
});

function onDismissSyncFooter() {
  footerSessionActive.value = false;
  if (deleteRunner.phase.value === "done") deleteRunner.reset();
}

const photoPaneBusy = computed(() => photosLoading.value || job.value.status === "cataloging");

const activeAlbum = computed(() => albums.value.find(a => a.topicId === activeAlbumId.value));
const selectedCount = computed(() => selectedIds.value.size);

function clearSelection() {
  selectedIds.value = new Set();
}

const {
  intent,
  selectMode,
  downloadIntentLabel,
  deleteIntentLabel,
  guardManageAction: guardCloudManageAction,
  enterIntent,
  exitIntent
} = useCloudSyncIntent({
  canManage: canManageCloudSpace,
  selectedCount,
  clearSelection
});

/** 归一四态；缺省按 downloaded 兼容旧数据 */
function photoCloudState(photo: QzonePhotoView): string {
  const raw = (photo.cloudState || "").trim();
  if (raw) return raw;
  return photo.downloaded ? "synced" : "cloud_only";
}

function qzonePhotoTimeSortKey(photo: QzonePhotoView): number | null {
  const raw = photo.captureAt?.trim();
  if (!raw) return null;
  if (/^\d+$/.test(raw)) {
    const n = Number(raw);
    return n > 1e12 ? n : n * 1000;
  }
  const d = dayjs(raw);
  return d.isValid() ? d.valueOf() : null;
}

/** 抽屉列表：拍摄时间新→旧；无时间沉底 */
function sortQzonePhotosNewestFirst(list: QzonePhotoView[]): QzonePhotoView[] {
  return [...list].sort((a, b) => {
    const ta = qzonePhotoTimeSortKey(a);
    const tb = qzonePhotoTimeSortKey(b);
    if (ta != null && tb != null) {
      if (ta !== tb) return tb - ta;
      return a.assetId.localeCompare(b.assetId);
    }
    if (ta != null) return -1;
    if (tb != null) return 1;
    return a.assetId.localeCompare(b.assetId);
  });
}

/** 意图下筛态：对齐 iCloud — 下载=待下载|失败；移除=已下载；空闲=全部 */
const displayPhotos = computed(() => {
  let list = photos.value;
  if (intent.value === "download") {
    list = list.filter(p => {
      const s = photoCloudState(p);
      return s === "cloud_only" || s === "download_failed";
    });
  } else if (intent.value === "delete") {
    list = list.filter(p => photoCloudState(p) === "synced");
  }
  return sortQzonePhotosNewestFirst(list);
});

function isSelected(assetId: string) {
  return selectedIds.value.has(assetId);
}

/** 仅按意图+云态判断可勾（不含忙时护栏；进度刷新剪勾选时用） */
function isSelectableInIntent(photo: QzonePhotoView): boolean {
  if (!intent.value) return false;
  const s = photoCloudState(photo);
  if (intent.value === "delete") return s === "synced";
  // 下载意图：待下载 / 失败可勾；下载中不可勾
  return s === "cloud_only" || s === "download_failed";
}

function canSelectPhoto(photo: QzonePhotoView): boolean {
  if (!canManageCloudSpace.value) return false;
  return isSelectableInIntent(photo);
}

function photoStateLabel(photo: QzonePhotoView): string {
  return cloudStateLabel(photoCloudState(photo));
}

function photoStateTagColor(photo: QzonePhotoView): string {
  return cloudStateTagColor(photoCloudState(photo));
}

function toggleSelect(assetId: string) {
  const next = new Set(selectedIds.value);
  if (next.has(assetId)) next.delete(assetId);
  else next.add(assetId);
  selectedIds.value = next;
}

function removeSelectionKeys(keys: string[]) {
  if (keys.length === 0) return;
  const drop = new Set(keys);
  const next = new Set(selectedIds.value);
  for (const k of drop) next.delete(k);
  selectedIds.value = next;
}

/** 意图内点格勾选；空闲不预览（同步抽屉灯箱已去掉） */
function onCellClick(row: { photo: QzonePhotoView }) {
  if (!intent.value) return;
  if (!canSelectPhoto(row.photo)) {
    const s = photoCloudState(row.photo);
    if (intent.value === "delete") {
      $feedback.message.info("仅已下载到本地的项可勾选移除");
    } else if (s === "downloading") {
      $feedback.message.info("下载中的项不可勾选");
    } else {
      $feedback.message.info("仅待下载或失败项可勾选下载");
    }
    return;
  }
  toggleSelect(row.photo.assetId);
}

const photoFrameRef = ref<HTMLElement | null>(null);
let qzoneSelectSnapshot: Set<string> | null = null;

const {
  marqueeStyle: qzoneMarqueeStyle,
  marqueeActive: qzoneMarqueeActive,
  onPointerDown: onQzoneMarqueePointerDown,
  onDragStart: onQzoneDragStart
} = useMarqueeDrag({
  onBegin() {
    qzoneSelectSnapshot = new Set(selectedIds.value);
  },
  onUpdate(box) {
    const frame = photoFrameRef.value;
    if (!frame) return;
    if (box.width < MIN_MARQUEE_PX && box.height < MIN_MARQUEE_PX) {
      if (qzoneSelectSnapshot) selectedIds.value = new Set(qzoneSelectSnapshot);
      return;
    }
    const next = new Set(qzoneSelectSnapshot ?? []);
    const want = new Set(hitTestMarqueeKeys(frame, box));
    for (const photo of displayPhotos.value) {
      if (!want.has(photo.assetId) || !canSelectPhoto(photo)) continue;
      next.add(photo.assetId);
    }
    selectedIds.value = next;
  },
  onEnd(committed) {
    if (!committed && qzoneSelectSnapshot) selectedIds.value = new Set(qzoneSelectSnapshot);
    qzoneSelectSnapshot = null;
  }
});

function onPhotoPointerDown(event: PointerEvent) {
  if (!canManageCloudSpace.value || !intent.value) return;
  const scroll = photoScrollRef.value;
  const frame = photoFrameRef.value;
  if (!scroll || !frame) return;
  onQzoneMarqueePointerDown(event, { scrollEl: scroll, frameEl: frame });
}

/** 意图先行：下载 — 首次进入筛选；再次点击执行子集入队 */
async function onDownloadIntentClick() {
  if (!guardCloudManageAction()) return;
  if (intent.value !== "download") {
    enterIntent("download");
    return;
  }
  if (selectedCount.value === 0) {
    $feedback.message.warning("请先勾选要下载的照片");
    return;
  }
  if (!activeAlbumId.value) {
    $feedback.message.warning("请先选择相册");
    return;
  }
  const picked = displayPhotos.value.filter(p => selectedIds.value.has(p.assetId) && isSelectableInIntent(p));
  if (!picked.length) {
    $feedback.message.warning("请先勾选要下载的照片");
    return;
  }
  try {
    const ids = picked.map(p => p.assetId);
    await startSyncBatch(activeAlbumId.value, ids);
    footerSessionActive.value = true;
    removeSelectionKeys(ids);
  } catch (e) {
    await handleQzoneApiError(e, "启动失败");
  }
}

/** 意图先行：移除 — 首次进入筛选；再次点击走删云确认 */
function onDeleteIntentClick() {
  if (!guardCloudManageAction()) return;
  if (intent.value !== "delete") {
    enterIntent("delete");
    return;
  }
  confirmDeleteCloud();
}

const CLOUD_DELETE_HINT = "只删除 QQ 空间云端副本，电脑里已下载的文件会保留。删除后通常无法在空间回收站恢复，请确认后再继续。";

function confirmDeleteCloud() {
  if (!guardCloudManageAction()) return;
  const album = activeAlbum.value;
  const albumId = activeAlbumId.value;
  if (!albumId) return;
  const picked = displayPhotos.value.filter(p => selectedIds.value.has(p.assetId) && photoCloudState(p) === "synced");
  if (!picked.length) {
    $feedback.message.warning("请先勾选要从 QQ 空间移除的照片（须已下载到本地）");
    return;
  }

  void (async () => {
    try {
      await $feedback.confirm(CLOUD_DELETE_HINT, {
        title: `从 QQ 空间移除所选 ${picked.length} 项？`,
        okText: "确认从 QQ 空间移除",
        cooldownMs: 1500
      });
    } catch {
      return;
    }
    if (deletingCloud.value || deleteRunner.isRunning.value) return;
    deletingCloud.value = true;
    footerSessionActive.value = true;
    const items = picked.map(p => ({
      albumId: p.albumId || albumId,
      assetId: p.assetId,
      sloc: p.sloc || p.assetId,
      albumPriv: album?.albumPriv ?? 1
    }));
    await deleteRunner.start(
      {
        progressEvent: QZONE_CLOUD_DELETE_PROGRESS_EVENT,
        items,
        deleteFn: runQzoneCloudDelete,
        isAuthFailure: isQzoneAuthExpiredError,
        onAuthFailure: () => applyAuthExpiredUi(true),
        connectingTip: "正在连接 QQ 空间…",
        runningHeadline: "正在从 QQ 空间移除…"
      },
      keepIds => void onCloudDeleteFinished(keepIds)
    );
  })();
}

/** 适配共享删云弹窗；缺 failedAssetIds 时失败则整批保留勾选（对齐旧行为） */
async function runQzoneCloudDelete(items: { assetId: string }[]): Promise<CloudSyncDeleteNormalizedResult> {
  const res = await deleteQzonePhotos(items as QzoneDeletePhotoItem[]);
  let failedAssetIds = res.failedAssetIds?.length ? [...res.failedAssetIds] : [];
  if (res.failed > 0 && failedAssetIds.length === 0) {
    failedAssetIds = items.map(i => i.assetId);
  }
  return {
    deleted: res.deleted,
    failed: res.failed,
    message: res.message,
    failedAssetIds
  };
}

/** 删云结束：只保留失败项勾选，刷新列表；不退出意图 */
async function onCloudDeleteFinished(keepAssetIds: string[]) {
  const keep = new Set(keepAssetIds);
  selectedIds.value = new Set([...selectedIds.value].filter(id => keep.has(id)));
  try {
    await loadAlbums();
  } finally {
    deletingCloud.value = false;
  }
}

/** 按日分组；基于意图筛后的 displayPhotos */
const photoGroups = computed(() => {
  type Row = { photo: QzonePhotoView };
  const buckets = new Map<string, { key: string; label: string; sort: number; items: Row[] }>();
  displayPhotos.value.forEach(photo => {
    const parsed = parseCaptureDay(photo.captureAt);
    const key = parsed?.key ?? UNKNOWN_DAY;
    const label = parsed?.label ?? "未知时间";
    const sort = parsed?.sort ?? -1;
    let g = buckets.get(key);
    if (!g) {
      g = { key, label, sort, items: [] };
      buckets.set(key, g);
    }
    g.items.push({ photo });
  });
  return [...buckets.values()].sort((a, b) => b.sort - a.sort);
});

function parseCaptureDay(raw?: string | null): { key: string; label: string; sort: number } | null {
  if (!raw?.trim()) return null;
  const s = raw.trim();
  let d = dayjs(s);
  if (!d.isValid() && /^\d+$/.test(s)) {
    const n = Number(s);
    d = dayjs(n > 1e12 ? n : n * 1000);
  }
  if (!d.isValid()) return null;
  const key = d.format("YYYY-MM-DD");
  return { key, label: d.format("YYYY年M月D日"), sort: d.startOf("day").valueOf() };
}

async function refreshAuth() {
  const s = await getQzoneAuthState();
  loggedIn.value = !!s.loggedIn;
  uin.value = s.uin || "";
}

let applyingAuthExpired = false;
async function applyAuthExpiredUi(showToast = true) {
  if (applyingAuthExpired) return;
  applyingAuthExpired = true;
  try {
    try {
      await logoutQzone();
    } catch {
      /* session 可能已清 */
    }
    loggedIn.value = false;
    uin.value = "";
    albums.value = [];
    photos.value = [];
    activeAlbumId.value = "";
    exitIntent();
    try {
      await refreshJob();
    } catch {
      /* ignore */
    }
    if (drawerOpen.value) void refreshQr();
    if (showToast) {
      $feedback.message.warning("QQ 空间登录已失效，请重新扫码登录");
    }
  } finally {
    applyingAuthExpired = false;
  }
}

async function handleQzoneApiError(e: unknown, fallback: string) {
  if (isQzoneAuthExpiredError(e)) {
    await applyAuthExpiredUi(true);
    return;
  }
  $feedback.message.error(e instanceof Error ? e.message : String(e) || fallback);
}

async function loadAlbums() {
  albumsLoading.value = true;
  try {
    albums.value = await listQzoneAlbums();
    if (!activeAlbumId.value && albums.value.length) {
      await selectAlbum(albums.value[0].topicId);
    } else if (activeAlbumId.value && !albums.value.some(a => a.topicId === activeAlbumId.value)) {
      activeAlbumId.value = "";
      photos.value = [];
      if (albums.value.length) await selectAlbum(albums.value[0].topicId);
    } else if (activeAlbumId.value) {
      await selectAlbum(activeAlbumId.value, true);
    }
  } catch (e) {
    await handleQzoneApiError(e, "拉取相册失败");
  } finally {
    albumsLoading.value = false;
  }
}

async function onRefreshCatalog() {
  if (!loggedIn.value || refreshingCatalog.value) return;
  if (!guardCloudManageAction()) return;
  refreshingCatalog.value = true;
  try {
    await loadAlbums();
    $feedback.message.success("目录已刷新");
  } finally {
    refreshingCatalog.value = false;
  }
}

async function selectAlbum(topicId: string, force = false) {
  if (!topicId) return;
  if (!force && activeAlbumId.value === topicId && photos.value.length) return;
  // 不支持跨相册勾选：换册退出意图；同册强制刷新保留意图（删云/下载后）
  if (activeAlbumId.value !== topicId) exitIntent();
  activeAlbumId.value = topicId;
  photosLoading.value = true;
  photos.value = [];
  try {
    photos.value = await listQzonePhotos(topicId);
    // 刷新后剪掉已不在当前筛态的勾选（勿用 canSelectPhoto：忙时会误清）
    if (intent.value && selectedIds.value.size) {
      selectedIds.value = new Set(
        [...selectedIds.value].filter(id => {
          const p = photos.value.find(x => x.assetId === id);
          return !!p && isSelectableInIntent(p);
        })
      );
    }
  } catch (e) {
    await handleQzoneApiError(e, "拉取相片失败");
  } finally {
    photosLoading.value = false;
  }
}

function stopQrPoll() {
  if (qrPollTimer) {
    clearInterval(qrPollTimer);
    qrPollTimer = undefined;
  }
}

async function refreshQr() {
  if (!isTauri()) return;
  qrLoading.value = true;
  qrMessage.value = "";
  qrStatus.value = "idle";
  stopQrPoll();
  try {
    const start = await startQzoneQrLogin();
    qrImage.value = start.imageDataUrl;
    qrStatus.value = "waiting";
    qrMessage.value = "请使用手机 QQ 扫码登录";
    qrPollTimer = setInterval(() => {
      void tickQrPoll();
    }, 2000);
  } catch (e) {
    qrImage.value = "";
    qrStatus.value = "error";
    qrMessage.value = e instanceof Error ? e.message : String(e) || "获取二维码失败";
  } finally {
    qrLoading.value = false;
  }
}

async function tickQrPoll() {
  try {
    const r = await pollQzoneQrLogin();
    qrStatus.value = r.status;
    qrMessage.value = r.message;
    if (r.status === "success") {
      stopQrPoll();
      loggedIn.value = true;
      uin.value = r.auth?.uin || "";
      $feedback.message.success(r.message || `已登录 QQ ${uin.value}`);
      void loadAlbums();
    } else if (r.status === "expired" || r.status === "error") {
      stopQrPoll();
      if (r.message.includes("p_skey")) {
        window.setTimeout(() => {
          void refreshQr();
        }, 800);
      }
    }
  } catch (e) {
    stopQrPoll();
    qrStatus.value = "error";
    qrMessage.value = e instanceof Error ? e.message : String(e) || "轮询失败";
  }
}

async function onLogout() {
  try {
    await logoutQzone();
    loggedIn.value = false;
    uin.value = "";
    albums.value = [];
    photos.value = [];
    activeAlbumId.value = "";
    exitIntent();
    await refreshJob();
    if (drawerOpen.value) void refreshQr();
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "退出失败");
  }
}

async function onSyncAll() {
  if (!guardCloudManageAction()) return;
  try {
    await startSyncAll();
    footerSessionActive.value = true;
  } catch (e) {
    await handleQzoneApiError(e, "启动失败");
  }
}

async function onSyncAlbum() {
  if (!guardCloudManageAction()) return;
  if (!activeAlbumId.value) {
    $feedback.message.warning("请先选择相册");
    return;
  }
  try {
    await startSyncAlbum(activeAlbumId.value);
    footerSessionActive.value = true;
  } catch (e) {
    await handleQzoneApiError(e, "启动失败");
  }
}

async function onUploadToAlbum() {
  if (!isTauri() || uploadingAlbum.value || busy.value) return;
  const albumId = activeAlbumId.value;
  if (!albumId) {
    $feedback.message.warning("请先选择相册");
    return;
  }
  let selected: string | string[] | null;
  try {
    selected = await open({
      multiple: true,
      title: `上传到「${activeAlbum.value?.name || "本相册"}」`,
      filters: [
        {
          name: "图片 / 视频",
          extensions: ["jpg", "jpeg", "png", "gif", "bmp", "webp", "heic", "heif", "mp4", "mov", "m4v"]
        }
      ]
    });
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "打开文件框失败");
    return;
  }
  if (selected == null) return;
  const paths = (Array.isArray(selected) ? selected : [selected]).map(String).filter(Boolean);
  if (!paths.length) return;

  uploadingAlbum.value = true;
  try {
    const result = await uploadQzonePhotos(albumId, paths);
    if (result.uploaded > 0) {
      $feedback.message.success(result.message);
      await selectAlbum(albumId, true);
      try {
        albums.value = await listQzoneAlbums();
      } catch {
        /* ignore */
      }
    } else {
      $feedback.message.error(result.message || "上传失败");
    }
  } catch (e) {
    await handleQzoneApiError(e, "上传失败");
  } finally {
    uploadingAlbum.value = false;
  }
}

/**
 * 就地合并四态到现有宫格行（不清 photos、不打 QQ 网）
 * @note 进度回写专用；整表重拉会空白闪一下
 */
async function patchPhotosCloudStates() {
  const albumId = activeAlbumId.value;
  if (!albumId || !photos.value.length) return;
  try {
    const states = await getQzoneAlbumCloudStates(albumId);
    let changed = false;
    const next = photos.value.map(p => {
      const state = states[p.assetId] || p.cloudState || (p.downloaded ? "synced" : "cloud_only");
      const downloaded = state === "synced";
      if (p.cloudState === state && p.downloaded === downloaded) return p;
      changed = true;
      return { ...p, cloudState: state, downloaded };
    });
    if (changed) photos.value = next;
    // 意图内勾选：剪掉已不可选（如刚变成 downloading / synced）
    if (intent.value && selectedIds.value.size) {
      selectedIds.value = new Set(
        [...selectedIds.value].filter(id => {
          const p = photos.value.find(x => x.assetId === id);
          return !!p && isSelectableInIntent(p);
        })
      );
    }
  } catch {
    /* 进度回写失败不打扰浏览 */
  }
}

/** 下载进度驱动宫格角标就地更新（节流） */
const throttledPatchPhotosOnProgress = useThrottleFn(
  () => {
    if (drawerOpen.value && loggedIn.value && activeAlbumId.value) {
      void patchPhotosCloudStates();
    }
  },
  800,
  true,
  true
);

qzoneJobHooks.onJobEvent = (payload, prev) => {
  const wasActive = prev === "cataloging" || prev === "downloading" || prev === "paused";
  if (drawerOpen.value && loggedIn.value && activeAlbumId.value) {
    if (payload.status === "downloading" || payload.status === "cataloging") {
      throttledPatchPhotosOnProgress();
    } else if (wasActive && (payload.status === "done" || payload.status === "failed" || payload.status === "idle" || payload.status === "paused")) {
      void patchPhotosCloudStates();
    }
  }
};

let unlistenAuthExpired: UnlistenFn | undefined;

onMounted(async () => {
  if (!isTauri()) return;
  try {
    await refreshAuth();
    await hydrateJobFromTauri();
    unlistenAuthExpired = await listen("qzone-sync://auth-expired", () => {
      void applyAuthExpiredUi(true);
    });
  } catch {
    /* Web 预览无 invoke */
  }
});

onBeforeUnmount(() => {
  stopQrPoll();
  unlistenAuthExpired?.();
});

watch(drawerOpen, open => {
  if (!isTauri()) return;
  if (open) {
    syncQzoneFooterSessionWithJob();
    // 关抽屉再开：保留已加载相册/宫格，不重拉；仅未登录或首开无数据时取数
    if (loggedIn.value) {
      if (!albums.value.length) void loadAlbums();
    } else {
      void refreshAuth().then(() => {
        if (!loggedIn.value) void refreshQr();
        else void loadAlbums();
      });
    }
    void refreshJob();
  } else {
    stopQrPoll();
  }
});

watch(
  () => [job.value.status, starting.value, deleteRunner.phase.value] as const,
  () => syncQzoneFooterSessionWithJob()
);
</script>

<template>
  <SyncFabShell
    v-model:drawer-open="drawerOpen"
    :fab-stack-index="0"
    drawer-title="QQ 空间同步"
    drawer-class="qzone-sync-drawer"
  >
    <template #fab>
      <a-button class="fab-btn" :class="`fab-${fabState.color}`" shape="circle" size="large" :title="fabState.label">
        <SyncFabWave v-if="showFabProgress" :percent="fabState.percent" :tone="fabState.color" :size="46" />
        <CcIconifyIcon v-else :icon="fabIconName" :class="{ breathing: fabState.breathing }" width="28" height="28" />
      </a-button>
    </template>

    <template #drawer-extra>
      <a-space v-if="loggedIn" :size="8" align="center">
        <div class="drawer-extra-tag">
          QQ <span>{{ uin || "—" }}</span>
        </div>
        <a-button type="link" size="small" danger @click="onLogout">退出</a-button>
      </a-space>
    </template>

    <div v-if="!loggedIn" class="login-block">
      <div class="qr-wrap">
        <a-spin :spinning="qrLoading">
          <img v-if="qrImage" :src="qrImage" class="qr-img" alt="QQ 空间登录二维码" />
          <div v-else class="qr-placeholder">{{ qrMessage || "正在获取二维码…" }}</div>
        </a-spin>
      </div>
      <p class="qr-status" :class="qrStatus">{{ qrMessage }}</p>
      <a-button class="mt" :loading="qrLoading" @click="refreshQr">刷新二维码</a-button>
    </div>

    <div v-else class="browser">
      <div class="cloud-toolbar">
        <div class="toolbar-actions">
          <div class="toolbar-left">
            <a-tooltip v-bind="canManageCloudSpace ? { title: '下载全部相册待同步项' } : { title: TASK_BUSY_HINT }" placement="bottom">
              <a-button type="primary" :loading="starting && !intent" :disabled="!canManageCloudSpace" @click="onSyncAll">全部下载</a-button>
            </a-tooltip>
            <a-tooltip
              v-bind="
                !canManageCloudSpace
                  ? { title: TASK_BUSY_HINT }
                  : intent && intent !== 'download'
                    ? { title: '请先取消当前操作' }
                    : { title: '挑选未下载项后再下' }
              "
              placement="bottom"
            >
              <a-button
                type="primary"
                :ghost="intent !== 'download'"
                :loading="starting && intent === 'download'"
                :disabled="!canManageCloudSpace || (!!intent && intent !== 'download')"
                @click="onDownloadIntentClick"
              >
                {{ downloadIntentLabel }}
              </a-button>
            </a-tooltip>
            <a-tooltip
              v-bind="
                !canManageCloudSpace
                  ? { title: TASK_BUSY_HINT }
                  : intent && intent !== 'delete'
                    ? { title: '请先取消当前操作' }
                    : { title: '挑选已下载项后从 QQ 空间移除' }
              "
              placement="bottom"
            >
              <a-button
                danger
                :type="intent !== 'delete' ? 'default' : 'primary'"
                :loading="deletingCloud"
                :disabled="!canManageCloudSpace || (!!intent && intent !== 'delete')"
                @click="onDeleteIntentClick"
              >
                {{ deleteIntentLabel }}
              </a-button>
            </a-tooltip>
            <a-button v-if="intent" @click="exitIntent">取消</a-button>
          </div>
          <div class="toolbar-right">
            <a-button
              shape="circle"
              :loading="refreshingCatalog || albumsLoading"
              :disabled="!canManageCloudSpace"
              :title="canManageCloudSpace ? '刷新目录' : TASK_BUSY_HINT"
              @click="onRefreshCatalog"
            >
              <template #icon>
                <CcIconifyIcon icon="ant-design:reload-outlined" width="16px" height="16px" />
              </template>
            </a-button>
          </div>
        </div>
      </div>

      <div class="panes">
        <aside ref="albumPaneRef" class="album-pane">
          <a-spin :spinning="albumsLoading">
            <div v-for="a in albums" :key="a.topicId" class="album-item" :class="{ active: a.topicId === activeAlbumId }" @click="selectAlbum(a.topicId)">
              <div class="cover">
                <ProtocolLazyThumb v-if="a.coverUrl" protocol="qzoneimg" :remote-url="a.coverUrl" :scroll-root="albumPaneRef" qzone-kind="thumb" />
                <div v-else class="cover-ph">{{ a.name.slice(0, 1) }}</div>
              </div>
              <div class="meta">
                <div class="name" :title="a.name">{{ a.name }}</div>
                <div class="count">{{ a.total }} 项</div>
              </div>
            </div>
            <a-empty v-if="!albumsLoading && !albums.length" description="暂无相册" :image="false" />
          </a-spin>
        </aside>

        <section class="photo-pane">
          <div class="photo-head">
            <div class="photo-head-main">
              <span class="photo-head-title">{{ activeAlbum?.name || "请选择相册" }}</span>
              <span v-if="displayPhotos.length || photos.length" class="sub">
                <template v-if="selectMode && selectedCount">已选 {{ selectedCount }} · </template>
                显示 {{ displayPhotos.length }}
                <template v-if="intent"> / 本册 {{ photos.length }}</template>
                <template v-else-if="activeAlbum && activeAlbum.total > 0 && photos.length !== activeAlbum.total">
                  · 云端申报 {{ activeAlbum.total }}
                </template>
              </span>
            </div>
            <div class="photo-head-actions">
              <a-button size="small" type="primary" :disabled="busy || !activeAlbumId || uploadingAlbum || !!intent" @click="onSyncAlbum">
                下载本相册
              </a-button>
              <a-button size="small" :loading="uploadingAlbum" :disabled="busy || !activeAlbumId || uploadingAlbum || !!intent" @click="onUploadToAlbum">
                上传到本相册
              </a-button>
            </div>
          </div>
          <div
            ref="photoScrollRef"
            class="photo-scroll"
            :class="{ 'is-marquee': qzoneMarqueeActive }"
            @pointerdown="onPhotoPointerDown"
            @dragstart="onQzoneDragStart"
          >
            <a-spin :spinning="photoPaneBusy" :tip="job.status === 'cataloging' ? '正在枚举相册…' : undefined">
              <div v-if="photoGroups.length" ref="photoFrameRef" class="timeline">
                <section v-for="g in photoGroups" :key="g.key" class="day-group">
                  <h4 class="day-label">{{ g.label }}</h4>
                  <div class="grid">
                    <button
                      v-for="row in g.items"
                      :key="row.photo.assetId"
                      type="button"
                      class="cell"
                      :data-asset-id="row.photo.assetId"
                      :data-marquee-key="canSelectPhoto(row.photo) ? row.photo.assetId : undefined"
                      :class="{ selected: selectMode && isSelected(row.photo.assetId), 'select-mode': selectMode }"
                      :title="row.photo.name"
                      @click="onCellClick(row)"
                    >
                      <ProtocolLazyThumb
                        v-if="row.photo.thumbUrl"
                        protocol="qzoneimg"
                        :remote-url="row.photo.thumbUrl"
                        :scroll-root="photoScrollRef"
                        qzone-kind="thumb"
                        :kind="row.photo.mediaKind === 'video' ? 'video' : 'image'"
                        :ext="row.photo.name?.split('.').pop()"
                      />
                      <div v-else class="cell-ph" />
                      <a-tag class="cell-state" :color="photoStateTagColor(row.photo)" :bordered="false">
                        {{ photoStateLabel(row.photo) }}
                      </a-tag>
                    </button>
                  </div>
                </section>
                <div v-if="qzoneMarqueeStyle" class="sync-marquee" :style="qzoneMarqueeStyle" />
              </div>
              <a-empty
                v-else-if="!photosLoading && activeAlbumId"
                :description="intent ? (intent === 'download' ? '当前相册没有待下载项' : '当前相册没有已下载项') : '此相册暂无内容'"
                :image="false"
              />
            </a-spin>
          </div>
        </section>
      </div>

      <QzoneSyncFooter :job="job" :session-active="footerSessionActive" :starting="starting" @dismiss="onDismissSyncFooter" />
    </div>
  </SyncFabShell>
</template>

<style scoped lang="scss">
.fab-btn {
  width: 58px;
  height: 58px;
  padding: 0;
  cursor: inherit;
  background: var(--color-bg-container);
  display: flex;
  align-items: center;
  justify-content: center;
  box-shadow: 0 4px 12px rgba(0, 0, 0, 0.35);
  transition: transform 0.2s;
  &:hover,
  &:active {
    transform: scale(1.08);
    background: var(--color-bg-container);
    border-color: var(--color-primary);
    color: var(--color-primary);
  }
}
.fab-default {
  color: var(--color-text-tertiary);
}
.fab-processing {
  color: var(--color-primary);
}
.fab-success {
  color: var(--color-success);
}
.fab-warning {
  color: var(--color-warning);
}
.fab-error {
  color: var(--color-error);
}
.breathing {
  animation: fab-breathe 2.2s ease-in-out infinite;
}
@keyframes fab-breathe {
  0%,
  100% {
    transform: scale(1);
    opacity: 1;
  }
  50% {
    transform: scale(0.9);
    opacity: 0.55;
  }
}
@media (prefers-reduced-motion: reduce) {
  .breathing {
    animation: none;
    opacity: 0.7;
  }
}

.login-block {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
}
.drawer-extra-tag {
  font-size: 12px;
  color: var(--color-text-secondary);
  padding: 0 4px;
  span {
    color: var(--color-primary);
  }
}
.mt {
  margin-top: 12px;
}
.qr-wrap {
  display: flex;
  justify-content: center;
  min-height: 180px;
  margin: 8px 0;
}
.qr-img {
  width: 180px;
  height: 180px;
  display: block;
  border-radius: 8px;
  background: var(--color-bg-spotlight-light);
}
.qr-placeholder {
  width: 180px;
  height: 180px;
  display: flex;
  align-items: center;
  justify-content: center;
  text-align: center;
  padding: 12px;
  color: var(--color-text-tertiary);
  border: 1px dashed var(--border-color);
  border-radius: 8px;
}
.qr-status {
  text-align: center;
  margin: 0;
  color: var(--color-text-secondary);
  &.scanned {
    color: var(--color-primary);
  }
  &.success {
    color: var(--color-success);
  }
  &.error,
  &.expired {
    color: var(--color-error);
  }
}

.browser {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
  gap: 16px;
}
.cloud-toolbar {
  flex-shrink: 0;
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
.panes {
  display: flex;
  flex: 1;
  min-height: 0;
  border: 1px solid var(--border-color);
  border-radius: 8px;
  overflow: hidden;
}
.album-pane {
  width: 220px;
  flex-shrink: 0;
  overflow: auto;
  border-right: 1px solid var(--border-color);
  padding: 8px;
}
.album-item {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px;
  border-radius: 8px;
  cursor: pointer;
  &:hover {
    background: var(--color-overlay-hover);
  }
  &.active {
    background: var(--color-primary-bg);
  }
}
.cover {
  width: 44px;
  height: 44px;
  border-radius: 6px;
  overflow: hidden;
  flex-shrink: 0;
  background: var(--bg-color-secondary);
}
.cover-ph {
  width: 100%;
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  color: var(--color-text-tertiary);
  font-weight: 600;
}
.meta {
  min-width: 0;
}
.name {
  font-size: 13px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.count {
  font-size: 12px;
  color: var(--color-text-tertiary);
}
.photo-pane {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.photo-head {
  padding: 10px 14px;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  justify-content: space-between;
  flex-shrink: 0;
}
.photo-head-main {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: baseline;
  min-width: 0;
}
.photo-head-title {
  font-weight: 600;
}
.photo-head .sub {
  font-weight: 400;
  font-size: 12px;
  color: var(--color-text-tertiary);
}
.photo-head-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
  flex-shrink: 0;
}
.photo-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 0 14px 14px;
  overscroll-behavior: contain;
  user-select: none;
  &.is-marquee {
    cursor: crosshair;
  }
}
.timeline {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 16px;
}
.sync-marquee {
  position: absolute;
  z-index: 4;
  box-sizing: border-box;
  border: 1px solid var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
  pointer-events: none;
}
.day-group {
  min-width: 0;
}
.day-label {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
  position: sticky;
  top: 0;
  z-index: 1;
  padding: 4px 0;
  background: linear-gradient(to bottom, var(--bg-color) 70%, transparent);
}
.grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(112px, 1fr));
  gap: 8px;
  align-content: start;
}
.cell {
  position: relative;
  aspect-ratio: 1;
  padding: 0;
  border: none;
  border-radius: 8px;
  overflow: hidden;
  cursor: default;
  background: var(--bg-color-secondary);
  /* 避免 button 继承 font-size:0 时角标文字不可见 */
  font-size: 12px;
  &.select-mode {
    cursor: pointer;
  }
  &.selected::before {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 3;
    border-radius: inherit;
    background: var(--color-bg-mask-strong);
    opacity: 0.45;
    pointer-events: none;
  }
  &.selected::after {
    content: "";
    position: absolute;
    inset: 0;
    z-index: 4;
    box-sizing: border-box;
    border: 2px solid var(--color-primary);
    border-radius: inherit;
    pointer-events: none;
  }
}
.cell-ph {
  width: 100%;
  height: 100%;
  background: linear-gradient(90deg, var(--color-fill-tertiary), var(--color-fill-secondary), var(--color-fill-tertiary));
  background-size: 200% 100%;
}
/* 左下角常驻；尺寸压小以适配宫格 */
.cell-state {
  position: absolute;
  left: 4px;
  bottom: 4px;
  z-index: 5;
  max-width: calc(100% - 28px);
  margin: 0;
  padding: 0 5px;
  font-size: 11px;
  line-height: 18px;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}
</style>
