<!--
  桌面同步进度悬浮窗
  职责：复用 SyncFabWave 展示下载 / 删云百分比；点击恢复主窗并打开 iCloud 主页；未完成时进度球保持显示
  适用：独立 Tauri 窗口 label=sync-float；右键由 Rust 弹出系统原生菜单（不受 88×88 窗口裁剪）
-->
<script setup lang="ts">
import SyncFabWave from "@/views/album/cloudSync/components/SyncFabWave.vue";
import {
  getIcloudSyncActiveTask,
  ICLOUD_SYNC_CLOUD_DELETE_PROGRESS_EVENT,
  ICLOUD_SYNC_JOB_STATUS_EVENT,
  ICLOUD_SYNC_PROGRESS_EVENT,
  type IcloudSyncCloudDeleteProgressPayload,
  type IcloudSyncJobStatusResult,
  type IcloudSyncProgressPayload
} from "@/api/icloudSync";
import { isTauri } from "@/utils/tauri";
import { invokeLogged as invoke } from "@/utils/diag";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { emitTo, listen } from "@tauri-apps/api/event";

defineOptions({ name: "SyncFloatWindow" });

type WaveTone = "primary" | "processing" | "success" | "warning" | "error" | "default";
type FloatMode = "idle" | "sync" | "delete";

const percent = ref(0);
const tone = ref<WaveTone>("processing");
const mode = ref<FloatMode>("idle");

const appWindow = getCurrentWindow();

let unlisteners: Array<() => void> = [];
/** 拖动阈值（屏幕像素）：超过才交给系统拖动，否则按点击处理 */
const DRAG_THRESHOLD = 4;
let dragStarted = false;
let pointerStart: { x: number; y: number } | null = null;

function applySyncStatus(job: IcloudSyncJobStatusResult) {
  if (job.taskType !== "sync") return;
  mode.value = "sync";
  const total = Math.max(1, job.total || 0);
  const done = job.done || 0;
  percent.value = job.total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
  switch (job.status) {
    case "running":
    case "pending":
      tone.value = "processing";
      break;
    case "paused_session":
    case "paused_user":
      tone.value = "warning";
      break;
    case "failed":
      tone.value = "error";
      percent.value = job.total > 0 ? percent.value : 100;
      break;
    case "done":
      tone.value = (job.failed || 0) > 0 ? "error" : "success";
      percent.value = 100;
      break;
    default:
      break;
  }
}

function applyProgress(p: IcloudSyncProgressPayload) {
  if (mode.value === "delete") return;
  mode.value = "sync";
  if (p.total > 0) {
    percent.value = Math.min(100, Math.round((p.done / p.total) * 100));
  }
  if (tone.value === "success" || tone.value === "error") return;
  if (tone.value !== "warning") tone.value = "processing";
}

function applyDeleteProgress(p: IcloudSyncCloudDeleteProgressPayload & { finished?: boolean; failed?: number }) {
  mode.value = "delete";
  if (p.total > 0) {
    percent.value = Math.min(100, Math.round((p.processed / p.total) * 100));
  }
  if (p.finished) {
    tone.value = (p.failed || 0) > 0 ? "error" : "success";
    percent.value = 100;
    return;
  }
  if (p.total > 0 && p.processed >= p.total) {
    tone.value = "success";
  } else {
    tone.value = "processing";
  }
}

async function hydrate() {
  if (!isTauri()) return;
  try {
    const job = await getIcloudSyncActiveTask();
    if (job) applySyncStatus(job);
  } catch {
    /* 打开瞬间无任务可忽略 */
  }
}

/** 点击进度球：Rust 侧恢复主窗；仅任务完成后才隐藏进度球 */
async function openIcloudFromFloat() {
  try {
    await invoke("sync_float_open_icloud");
  } catch {
    try {
      await emitTo("main", "app:navigate", "icloud");
    } catch {
      /* 主窗未就绪时仍尝试聚焦 */
    }
    try {
      await invoke("sync_float_focus_main");
    } catch {
      /* ignore */
    }
  }
}

/**
 * 按下时不立即 startDragging：Windows 上它会投递 WM_NCLBUTTONDOWN 进入系统拖动循环，
 * 页面随后收不到 pointerup，点击就失效。改为移动超过阈值才开始拖动。
 */
function onPointerDown(ev: PointerEvent) {
  if (ev.button !== 0) return;
  dragStarted = false;
  pointerStart = { x: ev.screenX, y: ev.screenY };
}

function onPointerMove(ev: PointerEvent) {
  const start = pointerStart;
  if (!start || dragStarted) return;
  const dx = Math.abs(ev.screenX - start.x);
  const dy = Math.abs(ev.screenY - start.y);
  if (dx <= DRAG_THRESHOLD && dy <= DRAG_THRESHOLD) return;
  dragStarted = true;
  void appWindow.startDragging();
}

function onPointerUp(ev: PointerEvent) {
  if (ev.button !== 0) return;
  const start = pointerStart;
  const dragged = dragStarted;
  pointerStart = null;
  dragStarted = false;
  if (!start || dragged) return;
  void openIcloudFromFloat();
}

function onPointerCancel() {
  pointerStart = null;
  dragStarted = false;
}

/** 右键菜单用系统原生菜单，避免被小窗口裁剪；菜单项由 Rust 处理 */
function onContextMenu(ev: MouseEvent) {
  ev.preventDefault();
  pointerStart = null;
  dragStarted = false;
  void invoke("sync_float_popup_menu").catch(() => {
    /* 菜单弹出失败不影响进度展示 */
  });
}

onMounted(async () => {
  document.documentElement.classList.add("sync-float-root");
  await hydrate();
  if (!isTauri()) return;
  unlisteners.push(
    await listen<IcloudSyncJobStatusResult>(ICLOUD_SYNC_JOB_STATUS_EVENT, ev => {
      applySyncStatus(ev.payload);
    })
  );
  unlisteners.push(
    await listen<IcloudSyncProgressPayload>(ICLOUD_SYNC_PROGRESS_EVENT, ev => {
      applyProgress(ev.payload);
    })
  );
  unlisteners.push(
    await listen<IcloudSyncCloudDeleteProgressPayload>(ICLOUD_SYNC_CLOUD_DELETE_PROGRESS_EVENT, ev => {
      applyDeleteProgress(ev.payload as IcloudSyncCloudDeleteProgressPayload & { finished?: boolean; failed?: number });
    })
  );
});

onBeforeUnmount(() => {
  document.documentElement.classList.remove("sync-float-root");
  for (const off of unlisteners) off();
  unlisteners = [];
});
</script>

<template>
  <div
    class="float-ball"
    @pointerdown="onPointerDown"
    @pointermove="onPointerMove"
    @pointerup="onPointerUp"
    @pointercancel="onPointerCancel"
    @contextmenu="onContextMenu"
  >
    <SyncFabWave :percent="percent" :tone="tone" :size="72" />
  </div>
</template>

<style scoped lang="scss">
.float-ball {
  width: 88px;
  height: 88px;
  display: flex;
  align-items: center;
  justify-content: center;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  user-select: none;
  -webkit-user-select: none;
}
</style>

<style lang="scss">
html.sync-float-root,
html.sync-float-root body,
html.sync-float-root #app {
  width: 88px;
  height: 88px;
  margin: 0;
  overflow: hidden;
  background: transparent !important;
}
</style>
