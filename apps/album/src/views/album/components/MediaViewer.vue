<!--
  本地相册全屏预览灯箱
  职责：图/视频/实况预览；Esc/方向键；缩放顶栏（静态图/Live）+ 擦除/修复/在资源管理器中显示/信息；底栏胶片条（含左右切）
  适用：album/index.vue（同步抽屉不提供灯箱）
  @note Teleport body；CS 下 top/高度扣 --cs-shell-bar-height，z-index 低于 ToolsBar(2000)；信息 Tooltip 介于灯箱与顶栏之间
  @note 静态图与实况静帧：套索擦除（MI-GAN）与高清修复（超分）互斥；另存 `{stem}_copy_*.jpg` 不改原图/不动 MOV
-->
<script setup lang="ts">
import LivePhotoPlayer from "./LivePhotoPlayer.vue";
import MediaEraseToolbar from "./MediaEraseToolbar.vue";
import MediaPreviewZoom from "./MediaPreviewZoom.vue";
import MediaViewerFilmstrip from "./MediaViewerFilmstrip.vue";
import { useAlbumPlaybackSrc } from "@/composables/useAlbumPlayback";
import { nudgeAlbumPlayback, revealAlbumInExplorer, saveAlbumCopy } from "@/api/album";
import $feedback from "@/utils/feedback";
import { formatUserFacingError } from "@/utils/userError";
import { getInpaintEngine } from "../erase/inpaintEngine";
import { mapEraseErrorMessage } from "../erase/eraseErrors";
import ImageCompareSlider from "../restore/ImageCompareSlider.vue";
import PhotoRestorePanel from "../restore/PhotoRestorePanel.vue";
import { getRestoreInferenceClient } from "../restore/restoreInferenceClient";
import type { RestoreRunStats } from "../restore/restoreProtocol";
import {
  appendLassoPoint,
  buildLassoMaskImageData,
  finalizeLassoPath,
  type LassoPoint
} from "../erase/lassoMask";
import { drawMarchingAnts, drawSelectionFill } from "../erase/lassoOverlay";
import { isTauri } from "@/utils/tauri";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useEventListener, useResizeObserver } from "@vueuse/core";
import dayjs from "dayjs";
import type { FlatFile, MediaFile, MediaGroup } from "../types";

/** 套索会话相位（擦除态内） */
type LassoPhase = "idle" | "drawing" | "closing" | "inferring";

const props = defineProps<{
  groups: MediaGroup[];
  initialGroupIdx: number;
  initialFileIdx: number;
}>();

const emit = defineEmits<{
  close: [filePath?: string];
  /** 擦除另存成功：父页并入列表并切到新文件 */
  erasedSaved: [file: MediaFile];
}>();

defineOptions({ name: "MediaViewer" });

/** CS 桌面端：擦除/修复另存等依赖本地 fs */
const inTauri = isTauri();

const currentIndex = ref(0);
/** 缩放工具栏 Teleport 挂载点 */
const zoomToolbarRef = ref<HTMLElement | null>(null);
/** 缩放组件：放大可平移时方向键交给它；擦除进入时复位旋转 */
const previewZoomRef = ref<{ canPan?: boolean; resetRotation?: () => void } | null>(null);
// 加载失败占位：切换时重置，避免上一张的失败态延续到下一张
const loadFailed = ref(false);

/** —— 擦除态（套索松手即擦） —— */
const eraseMode = ref(false);
const lassoPhase = ref<LassoPhase>("idle");
/** 进入擦除时的原图绝对路径（保存时用） */
const eraseSourcePath = ref("");
/** 擦除结果历史（dataUrl）；index 指向当前展示 */
const eraseHistory = ref<string[]>([]);
const eraseHistoryIndex = ref(-1);
const eraseBlobs = ref<(Blob | null)[]>([]);
const lassoCanvasRef = ref<HTMLCanvasElement | null>(null);
const eraseWrapRef = ref<HTMLElement | null>(null);
let lassoCtx: CanvasRenderingContext2D | null = null;
let lassoPoints: LassoPoint[] = [];
let closedLassoPoints: LassoPoint[] = [];
let lassoPointerId: number | null = null;
let dashOffset = 0;
let animRaf = 0;
/** 推理世代：退出擦除态后忽略过期结果 */
let eraseGeneration = 0;
/** 推理用原图 Blob（进入擦除时拉取） */
let eraseSourceBlob: Blob | null = null;

const eraseBusy = computed(
  () => lassoPhase.value === "closing" || lassoPhase.value === "inferring"
);
/** drawing / closing / inferring 时锁缩放平移 */
const lockZoomTransform = computed(() => lassoPhase.value !== "idle");
/** 擦除态抓手平移（含 100%）；与套索互斥 */
const erasePanTool = ref(false);

/** index=-1 为原图；>=0 为擦除结果栈 */
const canEraseUndo = computed(() => eraseHistoryIndex.value >= 0);
const canEraseRedo = computed(() => eraseHistoryIndex.value < eraseHistory.value.length - 1);
const canEraseSave = computed(() => eraseHistoryIndex.value >= 0);
const eraseDisplaySrc = computed(() => {
  if (eraseHistoryIndex.value >= 0) {
    return eraseHistory.value[eraseHistoryIndex.value] || "";
  }
  return "";
});
/** 普通图与实况静帧可擦除；视频不可 */
const canShowEraseEntry = computed(() => {
  const kind = current.value?.file.kind;
  return inTauri && (kind === "image" || kind === "livephoto") && !loadFailed.value;
});

/** 高清修复入口：与擦除同条件，互斥 */
const canShowRestoreEntry = computed(() => canShowEraseEntry.value);
const restoreMode = ref(false);
const restoreBusy = ref(false);
const restoreSourcePath = ref("");
const restoreSourceBlob = ref<Blob | null>(null);
const restoreBeforeUrl = ref("");
const restoreAfterUrl = ref("");
const restoreResultBlob = ref<Blob | null>(null);
const restoreStats = ref<RestoreRunStats | null>(null);
const restoreHasPreview = computed(() => Boolean(restoreAfterUrl.value));

const flatFiles = computed<FlatFile[]>(() => {
  const result: FlatFile[] = [];
  for (const group of props.groups) {
    for (const file of group.files) {
      result.push({ file, groupName: group.dirName });
    }
  }
  return result;
});

const current = computed<FlatFile | null>(() => flatFiles.value[currentIndex.value] ?? null);

/** 在资源管理器中显示：仅桌面端且当前文件有本地路径时提供 */
const canRevealInExplorer = computed(() => inTauri && Boolean(current.value?.file.path?.trim()));

/** 在系统资源管理器中定位并选中灯箱当前文件 */
async function revealCurrentInExplorer() {
  const path = current.value?.file.path?.trim();
  if (!path) return;
  try {
    await revealAlbumInExplorer(path);
  } catch (e) {
    $feedback.message.error(formatUserFacingError(e, "在资源管理器中显示失败"));
  }
}

/** 打开灯箱后提前准备前后邻项的播放代理；当前张由打开时 ensure 负责 */
function nudgeNeighbors() {
  if (!isTauri()) return;
  const files = flatFiles.value;
  const paths: string[] = [];
  for (const delta of [-2, -1, 1, 2]) {
    const file = files[currentIndex.value + delta]?.file;
    if (!file || file.playbackPath) continue;
    if (file.kind === "video" && file.path) paths.push(file.path);
    else if (file.kind === "livephoto" && file.videoPath) paths.push(file.videoPath);
  }
  if (paths.length > 0) void nudgeAlbumPlayback(paths);
}

watch(currentIndex, nudgeNeighbors);

const canPrev = computed(() => currentIndex.value > 0);
const canNext = computed(() => currentIndex.value < flatFiles.value.length - 1);

const currentVideoPath = computed(() => {
  const file = current.value?.file;
  return file?.kind === "video" ? file.path : undefined;
});
const {
  playbackSrc: videoPlaybackSrc,
  width: videoPlaybackWidth,
  height: videoPlaybackHeight,
  loading: videoPlaybackLoading,
  error: videoPlaybackError
} = useAlbumPlaybackSrc(currentVideoPath);

function calcInitialIndex(): number {
  let idx = 0;
  for (let g = 0; g < props.initialGroupIdx && g < props.groups.length; g++) {
    idx += props.groups[g].files.length;
  }
  idx += props.initialFileIdx;
  return Math.min(Math.max(0, idx), Math.max(0, flatFiles.value.length - 1));
}

function prev() {
  if (canPrev.value) currentIndex.value--;
}

function next() {
  if (canNext.value) currentIndex.value++;
}

/** 胶片条点击：直接跳到目标索引（邻域窗口内） */
function goToIndex(index: number) {
  if (index < 0 || index >= flatFiles.value.length) return;
  currentIndex.value = index;
}

function close() {
  if (restoreMode.value) exitRestoreMode();
  emit("close", current.value?.file.path);
}

function revokeRestoreUrls() {
  if (restoreBeforeUrl.value) {
    URL.revokeObjectURL(restoreBeforeUrl.value);
    restoreBeforeUrl.value = "";
  }
  if (restoreAfterUrl.value) {
    URL.revokeObjectURL(restoreAfterUrl.value);
    restoreAfterUrl.value = "";
  }
}

function getMediaSrc(path: string): string {
  return convertFileSrc(path);
}

function isHeifFile(file: MediaFile): boolean {
  return file.ext === "heic" || file.ext === "heif";
}

/** 图片预览：HEIC/HEIF 用扫描阶段生成的全尺寸缓存 */
function imagePreviewSrc(file: MediaFile): string {
  if (isHeifFile(file) && file.previewPath) {
    return getMediaSrc(file.previewPath);
  }
  return getMediaSrc(file.path);
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  if (bytes < 1024 * 1024 * 1024) return (bytes / 1024 / 1024).toFixed(1) + " MB";
  return (bytes / 1024 / 1024 / 1024).toFixed(1) + " GB";
}

/** 拍摄时间展示；无效/空则不显示 */
function formatCaptureAt(raw: string | undefined): string | null {
  const s = (raw ?? "").trim();
  if (!s) return null;
  const d = dayjs(s);
  return d.isValid() ? d.format("YYYY-MM-DD HH:mm") : s;
}

/** 相对相册根目录展示；`.` / 空 → 根目录（与改拍摄时间弹窗一致） */
function formatDirLabel(rel?: string): string {
  const n = (rel ?? ".").trim().replace(/\\/g, "/") || ".";
  return n === "." || n === "" ? "根目录" : n;
}

const captureLabel = computed(() => formatCaptureAt(current.value?.file.captureAt));

const cameraLabel = computed(() => {
  const s = (current.value?.file.camera ?? "").trim();
  return s || null;
});

/** 分辨率：图/Live 用文件字段；单独视频优先打开时 ffmpeg 探测结果 */
const resolutionLabel = computed(() => {
  const file = current.value?.file;
  if (!file) return null;
  if (file.kind === "video") {
    const w = videoPlaybackWidth.value ?? file.width;
    const h = videoPlaybackHeight.value ?? file.height;
    if (!w || !h) return null;
    return `${w}×${h}`;
  }
  const w = file.width;
  const h = file.height;
  if (!w || !h) return null;
  return `${w}×${h}`;
});

const infoTitle = computed(() => current.value?.file.name ?? "");

/** 静态图/Live 静帧可缩放；单独视频走原生 controls */
const previewZoomable = computed(() => {
  const kind = current.value?.file.kind;
  return kind === "image" || kind === "livephoto";
});

/** 文件信息 tooltip：label:value 一行一项；空值字段不展示；不含 n/total */
const infoRows = computed<{ label: string; value: string }[]>(() => {
  const file = current.value?.file;
  if (!file) return [];
  const rows: { label: string; value: string }[] = [];
  rows.push({ label: "所在目录", value: formatDirLabel(file.relDir) });
  if (file.name) rows.push({ label: "文件名", value: file.name });
  if (captureLabel.value) rows.push({ label: "拍摄时间", value: captureLabel.value });
  if (cameraLabel.value) rows.push({ label: "设备", value: cameraLabel.value });
  if (resolutionLabel.value) rows.push({ label: "分辨率", value: resolutionLabel.value });
  rows.push({ label: "大小", value: formatSize(file.size) });
  return rows;
});

// 单独视频打开后把分辨率写回内存，便于同会话内切回仍显示
watch([videoPlaybackWidth, videoPlaybackHeight, current], () => {
  const file = current.value?.file;
  if (!file || file.kind !== "video") return;
  if (videoPlaybackWidth.value) file.width ??= videoPlaybackWidth.value;
  if (videoPlaybackHeight.value) file.height ??= videoPlaybackHeight.value;
});

function onMediaError() {
  loadFailed.value = true;
}

// 切换媒体时重置失败态；编辑态退出
watch(currentIndex, () => {
  loadFailed.value = false;
  if (eraseMode.value) exitEraseMode();
  if (restoreMode.value) exitRestoreMode();
});

/**
 * 父页删盘后 groups 收缩：空则关灯箱；索引越界夹到末张
 * 删当前项时同索引自然落到原下一张
 */
watch(
  () => flatFiles.value.length,
  len => {
    if (len === 0) {
      emit("close");
      return;
    }
    if (currentIndex.value >= len) currentIndex.value = len - 1;
  }
);

function syncLassoCanvasSize() {
  const wrap = eraseWrapRef.value;
  const canvas = lassoCanvasRef.value;
  if (!wrap || !canvas) return;
  const w = Math.max(1, Math.floor(wrap.clientWidth));
  const h = Math.max(1, Math.floor(wrap.clientHeight));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
    lassoCtx = canvas.getContext("2d", { willReadFrequently: true });
    // resize 丢弃未完成圈
    if (lassoPhase.value === "drawing") resetLassoStroke();
  }
}

function ensureLassoCtx(): CanvasRenderingContext2D | null {
  const canvas = lassoCanvasRef.value;
  if (!canvas) return null;
  lassoCtx = canvas.getContext("2d", { willReadFrequently: true });
  return lassoCtx;
}

function clearLassoCanvas() {
  const canvas = lassoCanvasRef.value;
  const ctx = ensureLassoCtx();
  if (!canvas || !ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
}

function resetLassoStroke() {
  lassoPoints = [];
  closedLassoPoints = [];
  lassoPointerId = null;
  if (lassoPhase.value === "drawing") lassoPhase.value = "idle";
  stopLassoAnim();
  clearLassoCanvas();
}

function lassoPos(event: PointerEvent): LassoPoint | null {
  const canvas = lassoCanvasRef.value;
  if (!canvas) return null;
  const rect = canvas.getBoundingClientRect();
  if (rect.width < 1 || rect.height < 1) return null;
  return {
    x: ((event.clientX - rect.left) / rect.width) * canvas.width,
    y: ((event.clientY - rect.top) / rect.height) * canvas.height
  };
}

function stopLassoAnim() {
  if (animRaf) {
    cancelAnimationFrame(animRaf);
    animRaf = 0;
  }
}

function paintLassoFrame(closed: boolean, withFill: boolean, pulse = 1) {
  const canvas = lassoCanvasRef.value;
  const ctx = ensureLassoCtx();
  if (!canvas || !ctx) return;
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  const pts = closed && closedLassoPoints.length ? closedLassoPoints : lassoPoints;
  if (withFill && pts.length >= 3) drawSelectionFill(ctx, pts, pulse);
  drawMarchingAnts(ctx, pts, closed, dashOffset);
}

function startLassoAnim(mode: "drawing" | "closing" | "inferring") {
  stopLassoAnim();
  const tick = () => {
    dashOffset = (dashOffset + 0.6) % 20;
    const closed = mode !== "drawing";
    const withFill = mode === "closing" || mode === "inferring";
    const pulse =
      mode === "inferring" ? 0.72 + 0.28 * (0.5 + 0.5 * Math.sin(performance.now() / 220)) : 1;
    paintLassoFrame(closed, withFill, pulse);
    animRaf = requestAnimationFrame(tick);
  };
  animRaf = requestAnimationFrame(tick);
}

function onLassoDown(event: PointerEvent) {
  if (!eraseMode.value || erasePanTool.value || lassoPhase.value !== "idle") return;
  event.preventDefault();
  event.stopPropagation();
  const canvas = lassoCanvasRef.value;
  const pt = lassoPos(event);
  if (!canvas || !pt) return;
  lassoPoints = [];
  closedLassoPoints = [];
  appendLassoPoint(lassoPoints, pt);
  lassoPhase.value = "drawing";
  lassoPointerId = event.pointerId;
  canvas.setPointerCapture(event.pointerId);
  startLassoAnim("drawing");
}

function onLassoMove(event: PointerEvent) {
  if (lassoPhase.value !== "drawing" || lassoPointerId !== event.pointerId) return;
  const pt = lassoPos(event);
  if (!pt) return;
  appendLassoPoint(lassoPoints, pt);
}

/**
 * 释放指针捕获。
 * @note 必须先清空 lassoPointerId：WebView 里 releasePointerCapture 常同步触发
 * pointercancel，若仍持有 pointerId，cancel 会把路径清掉，松手后看起来「圈一下就没了」。
 */
function releaseLassoPointer(event: PointerEvent) {
  lassoPointerId = null;
  try {
    lassoCanvasRef.value?.releasePointerCapture(event.pointerId);
  } catch {
    /* already released */
  }
}

async function onLassoUp(event: PointerEvent) {
  if (lassoPhase.value !== "drawing") return;
  if (lassoPointerId !== null && event.pointerId !== lassoPointerId) return;

  // 先快照再释放：cancel 竞态不得清空正在 finalize 的点列
  const canvas = lassoCanvasRef.value;
  const snapshot = lassoPoints.slice();
  releaseLassoPointer(event);

  if (!canvas) {
    resetLassoStroke();
    return;
  }
  const finalized = finalizeLassoPath(snapshot, canvas.width, canvas.height);
  // album 关闭了 strictNullChecks，`!ok` 收不窄布尔判别联合，改用 reason 字段判断失败支
  if ("reason" in finalized) {
    $feedback.message.warning(finalized.reason === "tooSmall" ? "圈选范围过小" : "请圈选要擦除的区域");
    resetLassoStroke();
    return;
  }
  closedLassoPoints = finalized.points;
  lassoPoints = finalized.points;
  await runLassoErasePipeline(canvas);
}

/** 系统取消手势：不触发推理；主动松手触发的 cancel 因 pointerId 已清空而忽略 */
function onLassoCancel(event: PointerEvent) {
  if (lassoPhase.value !== "drawing") return;
  // 已进入 onLassoUp 释放流程时 pointerId 为空，切勿清路径
  if (lassoPointerId === null || event.pointerId !== lassoPointerId) return;
  releaseLassoPointer(event);
  resetLassoStroke();
}

/**
 * closing 确认动画 → inferring（与 MI-GAN 并行，最短约 400ms）→ 写历史
 */
async function runLassoErasePipeline(canvas: HTMLCanvasElement) {
  if (!eraseSourceBlob) {
    $feedback.message.warning("无法擦除：缺少底图");
    resetLassoStroke();
    return;
  }
  const gen = ++eraseGeneration;
  const hostMask = buildLassoMaskImageData(canvas.width, canvas.height, closedLassoPoints);

  lassoPhase.value = "closing";
  startLassoAnim("closing");
  await sleep(300);
  if (gen !== eraseGeneration || !eraseMode.value) return;

  lassoPhase.value = "inferring";
  startLassoAnim("inferring");

  let source = eraseSourceBlob;
  if (eraseHistoryIndex.value >= 0) {
    const prev = eraseBlobs.value[eraseHistoryIndex.value];
    if (prev) source = prev;
  }

  const inferStarted = performance.now();
  try {
    const engine = await getInpaintEngine();
    const result = await engine.erase(source, hostMask);
    const waitMore = Math.max(0, 400 - (performance.now() - inferStarted));
    if (waitMore > 0) await sleep(waitMore);
    if (gen !== eraseGeneration || !eraseMode.value) return;

    const nextIndex = eraseHistoryIndex.value + 1;
    eraseHistory.value = eraseHistory.value.slice(0, nextIndex);
    eraseBlobs.value = eraseBlobs.value.slice(0, nextIndex);
    eraseHistory.value.push(result.dataUrl);
    eraseBlobs.value.push(result.blob);
    eraseHistoryIndex.value = eraseHistory.value.length - 1;
    resetLassoStroke();
    lassoPhase.value = "idle";
    $feedback.message.success("已擦除");
  } catch (e) {
    if (gen !== eraseGeneration || !eraseMode.value) return;
    resetLassoStroke();
    lassoPhase.value = "idle";
    $feedback.message.error(mapEraseErrorMessage(e));
  }
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms));
}

async function enterRestoreMode() {
  const file = current.value?.file;
  if (!file || (file.kind !== "image" && file.kind !== "livephoto") || !inTauri) return;
  if (eraseMode.value) exitEraseMode();
  try {
    const res = await fetch(imagePreviewSrc(file));
    restoreSourceBlob.value = await res.blob();
  } catch {
    $feedback.message.error("无法读取原图");
    return;
  }
  revokeRestoreUrls();
  restoreSourcePath.value = file.path;
  restoreResultBlob.value = null;
  restoreStats.value = null;
  restoreBeforeUrl.value = URL.createObjectURL(restoreSourceBlob.value);
  restoreBusy.value = false;
  restoreMode.value = true;
  await nextTick();
  previewZoomRef.value?.resetRotation?.();
}

function exitRestoreMode() {
  // 关灯箱 / 退出修复态时中止 Worker（无单独取消键）
  try {
    getRestoreInferenceClient().abort();
  } catch {
    /* client 可能尚未创建 */
  }
  restoreBusy.value = false;
  restoreMode.value = false;
  restoreSourceBlob.value = null;
  restoreSourcePath.value = "";
  restoreResultBlob.value = null;
  restoreStats.value = null;
  revokeRestoreUrls();
}

function onRestoreComplete(payload: {
  blob: Blob;
  stats: RestoreRunStats;
  width: number;
  height: number;
}) {
  if (restoreAfterUrl.value) URL.revokeObjectURL(restoreAfterUrl.value);
  restoreResultBlob.value = payload.blob;
  restoreAfterUrl.value = URL.createObjectURL(payload.blob);
  restoreStats.value = payload.stats;
  if (payload.stats.ep === "wasm") {
    $feedback.message.info("已用 CPU 完成修复（WebGPU 不可用或已回退）");
  }
}

function onRestoreTip(message: string) {
  $feedback.message.info(message);
}

async function saveRestore() {
  if (!restoreSourcePath.value || !restoreResultBlob.value || restoreBusy.value) return;
  $feedback.loading("保存中…");
  try {
    const buf = new Uint8Array(await restoreResultBlob.value.arrayBuffer());
    const saved = await saveAlbumCopy(restoreSourcePath.value, buf);
    $feedback.message.success("已另存副本");
    exitRestoreMode();
    emit("erasedSaved", saved);
  } catch (e) {
    $feedback.message.error(formatUserFacingError(e, "保存失败"));
  } finally {
    $feedback.closeLoading();
  }
}

function redoRestore() {
  if (restoreAfterUrl.value) {
    URL.revokeObjectURL(restoreAfterUrl.value);
    restoreAfterUrl.value = "";
  }
  restoreResultBlob.value = null;
  restoreStats.value = null;
}

async function enterEraseMode() {
  const file = current.value?.file;
  // 实况只擦静帧图（path / previewPath），不动配对 MOV
  if (!file || (file.kind !== "image" && file.kind !== "livephoto") || !inTauri) return;
  if (restoreMode.value) exitRestoreMode();
  const src = imagePreviewSrc(file);
  try {
    const res = await fetch(src);
    eraseSourceBlob = await res.blob();
  } catch {
    $feedback.message.error("无法读取原图");
    return;
  }
  eraseSourcePath.value = file.path;
  eraseHistory.value = [];
  eraseHistoryIndex.value = -1;
  eraseBlobs.value = [];
  lassoPhase.value = "idle";
  erasePanTool.value = false;
  eraseMode.value = true;
  await nextTick();
  // 套索坐标不跟 CSS rotate；进入擦除态强制回正，并禁用旋转按钮
  previewZoomRef.value?.resetRotation?.();
  await nextTick();
  syncLassoCanvasSize();
  resetLassoStroke();
}

function exitEraseMode() {
  eraseGeneration += 1;
  stopLassoAnim();
  eraseMode.value = false;
  erasePanTool.value = false;
  lassoPhase.value = "idle";
  eraseSourceBlob = null;
  eraseSourcePath.value = "";
  eraseHistory.value = [];
  eraseHistoryIndex.value = -1;
  eraseBlobs.value = [];
  lassoPoints = [];
  closedLassoPoints = [];
  lassoPointerId = null;
  clearLassoCanvas();
}

watch(eraseBusy, busy => {
  if (busy) erasePanTool.value = false;
});

function undoErase() {
  if (!canEraseUndo.value || eraseBusy.value) return;
  eraseHistoryIndex.value -= 1;
  resetLassoStroke();
}

function redoErase() {
  if (!canEraseRedo.value || eraseBusy.value) return;
  eraseHistoryIndex.value += 1;
  resetLassoStroke();
}

async function saveErase() {
  if (!canEraseSave.value || !eraseSourcePath.value || eraseBusy.value) return;
  const blob = eraseBlobs.value[eraseHistoryIndex.value];
  if (!blob) return;
  $feedback.loading("保存中…");
  try {
    const buf = new Uint8Array(await blob.arrayBuffer());
    const saved = await saveAlbumCopy(eraseSourcePath.value, buf);
    $feedback.message.success("已另存副本");
    exitEraseMode();
    emit("erasedSaved", saved);
  } catch (e) {
    $feedback.message.error(formatUserFacingError(e, "保存失败"));
  } finally {
    $feedback.closeLoading();
  }
}

function onKeydown(e: KeyboardEvent) {
  switch (e.key) {
    case "Escape":
      e.preventDefault();
      e.stopPropagation();
      if (eraseMode.value) {
        // 拖圈中：只取消本圈；否则退出擦除态
        if (lassoPhase.value === "drawing") {
          resetLassoStroke();
          return;
        }
        if (lassoPhase.value === "idle") {
          exitEraseMode();
          return;
        }
        // closing/inferring：整段退出并丢弃过期结果
        exitEraseMode();
        return;
      }
      if (restoreMode.value) {
        exitRestoreMode();
        return;
      }
      close();
      break;
    case "ArrowLeft":
    case "ArrowRight":
    case "ArrowUp":
    case "ArrowDown":
      // 擦除/修复态不切图；非编辑且已放大时方向键交给缩放层平移
      if (eraseMode.value || restoreMode.value || previewZoomRef.value?.canPan) return;
      if (e.key === "ArrowLeft" && canPrev.value) prev();
      if (e.key === "ArrowRight" && canNext.value) next();
      break;
    default:
      break;
  }
}

useResizeObserver(eraseWrapRef, () => {
  if (eraseMode.value) syncLassoCanvasSize();
});

onBeforeUnmount(() => {
  eraseGeneration += 1;
  stopLassoAnim();
  if (restoreMode.value) exitRestoreMode();
});

useEventListener(window, "keydown", onKeydown, { capture: true });

onMounted(() => {
  currentIndex.value = calcInitialIndex();
  nudgeNeighbors();
});
</script>

<template>
  <Teleport to="body">
    <div class="viewer-overlay" role="dialog" aria-modal="true" :aria-label="infoTitle || '预览'" @click="close">
      <div class="viewer-top-toolbar" @click.stop @dblclick.stop>
        <!-- 居中：缩放 + 信息/删除；关闭仍在右上角原位，只是归属顶栏 -->
        <div class="viewer-top-toolbar__center">
          <div ref="zoomToolbarRef" class="viewer-top-toolbar__zoom" />
          <!-- 右侧红框：擦除态操作栏；平时显示入口 -->
          <MediaEraseToolbar
            v-if="eraseMode"
            v-model:pan-tool="erasePanTool"
            :can-undo="canEraseUndo"
            :can-redo="canEraseRedo"
            :can-save="canEraseSave"
            :busy="eraseBusy"
            @undo="undoErase"
            @redo="redoErase"
            @save="saveErase"
            @cancel="exitEraseMode"
          />
          <PhotoRestorePanel
            v-else-if="restoreMode"
            :source-blob="restoreSourceBlob"
            :busy="restoreBusy"
            :has-preview="restoreHasPreview"
            @update:busy="restoreBusy = $event"
            @complete="onRestoreComplete"
            @tip="onRestoreTip"
            @save="saveRestore"
            @redo="redoRestore"
            @exit="exitRestoreMode"
          />
          <div v-else class="viewer-top-toolbar__extra">
            <a-button
              v-if="canShowEraseEntry"
              type="text"
              title="擦除"
              aria-label="擦除"
              @click="enterEraseMode"
            >
              <template #icon>
                <CcIconifyIcon icon="ant-design:highlight-outlined" width="20" height="20" />
              </template>
            </a-button>
            <a-button
              v-if="canShowRestoreEntry"
              type="text"
              title="高清修复"
              aria-label="高清修复"
              @click="enterRestoreMode"
            >
              <template #icon>
                <CcIconifyIcon icon="ant-design:expand-outlined" width="20" height="20" />
              </template>
            </a-button>
            <a-button
              v-if="canRevealInExplorer"
              type="text"
              title="在文件资源管理器中显示"
              aria-label="在文件资源管理器中显示"
              @click="revealCurrentInExplorer"
            >
              <template #icon>
                <CcIconifyIcon icon="ant-design:folder-open-outlined" width="20" height="20" />
              </template>
            </a-button>
            <!-- Tooltip 默认约 1030，低于灯箱 1500；抬到 1900 仍低于 ToolsBar(2000)。勿挂 overlay 内（overflow:hidden 会裁切） -->
            <a-tooltip placement="bottomLeft" :mouse-enter-delay="0.15" :z-index="1900">
              <template #title>
                <div class="viewer-info-tip">
                  <div v-for="row in infoRows" :key="row.label" class="viewer-info-tip__row">
                    <span class="viewer-info-tip__label">{{ row.label }}：</span>
                    <span class="viewer-info-tip__value">{{ row.value }}</span>
                  </div>
                </div>
              </template>
              <a-button type="text" aria-label="文件信息" :disabled="infoRows.length === 0">
                <template #icon>
                  <CcIconifyIcon icon="ant-design:info-circle-outlined" width="20" height="20" />
                </template>
              </a-button>
            </a-tooltip>
          </div>
        </div>
        <a-button class="viewer-top-toolbar__close" shape="circle" type="text" title="关闭 (Esc)" aria-label="关闭" @click="close">
          <template #icon>
            <CcIconifyIcon icon="ant-design:close-outlined" width="20" height="20" />
          </template>
        </a-button>
      </div>

      <div class="viewer-content" @click.stop>
        <MediaPreviewZoom
          v-if="previewZoomable"
          ref="previewZoomRef"
          class="viewer-zoom-wrap"
          :active="true"
          :reset-key="current?.file.path"
          :toolbar-target="restoreMode ? null : zoomToolbarRef"
          :erase-mode="eraseMode || restoreMode"
          :erase-pan-tool="erasePanTool"
          :lock-transform="lockZoomTransform || restoreBusy || restoreMode"
        >
          <template v-if="current">
            <a-result v-if="loadFailed" status="error" title="无法加载该文件" :sub-title="current.file.name" class="viewer-result" />

            <!-- 高清修复对比预览 -->
            <div
              v-else-if="restoreMode && restoreBeforeUrl"
              class="restore-media-wrap"
            >
              <ImageCompareSlider
                v-if="restoreAfterUrl"
                :before-src="restoreBeforeUrl"
                :after-src="restoreAfterUrl"
              />
              <img
                v-else
                class="viewer-media viewer-img ant-image-img"
                :src="restoreBeforeUrl"
                alt=""
                draggable="false"
              />
            </div>

            <!-- 普通图，或实况进入擦除态时只展示静帧叠套索层 -->
            <div
              v-else-if="current.file.kind === 'image' || (eraseMode && current.file.kind === 'livephoto')"
              ref="eraseWrapRef"
              class="erase-media-wrap"
              :class="{ 'is-erase': eraseMode }"
            >
              <img
                v-if="eraseDisplaySrc"
                :key="`erase-${eraseHistoryIndex}`"
                class="viewer-media viewer-img ant-image-img"
                :src="eraseDisplaySrc"
                alt=""
                draggable="false"
              />
              <CcImage
                v-else
                class="viewer-media viewer-img"
                :src="imagePreviewSrc(current.file)"
                fit="contain"
                width="auto"
                height="auto"
                max-width="var(--viewer-media-max-w)"
                max-height="var(--viewer-media-max-h)"
                :lazy="true"
              />
              <canvas
                v-show="eraseMode"
                ref="lassoCanvasRef"
                class="erase-lasso"
                :class="{ 'is-pan-tool': erasePanTool }"
                @pointerdown="onLassoDown"
                @pointermove="onLassoMove"
                @pointerup="onLassoUp"
                @pointercancel="onLassoCancel"
              />
            </div>

            <div v-else-if="current.file.kind === 'livephoto'" class="live-container">
              <LivePhotoPlayer
                :key="current.file.path"
                :photo-path="current.file.path"
                :video-path="current.file.videoPath || ''"
                :photo-preview-path="current.file.previewPath"
                :playback-path="current.file.playbackPath"
              />
            </div>
          </template>
        </MediaPreviewZoom>

        <template v-else-if="current">
          <a-result v-if="loadFailed" status="error" title="无法加载该文件" :sub-title="current.file.name" class="viewer-result" />

          <div v-else-if="current.file.kind === 'video'" class="video-container">
            <img v-if="videoPlaybackLoading && current.file.thumbPath" :src="getMediaSrc(current.file.thumbPath)" class="viewer-media viewer-video" alt="" />
            <a-spin v-if="videoPlaybackLoading" class="video-prepare" tip="正在准备播放…" />
            <a-result v-else-if="videoPlaybackError" status="error" :title="videoPlaybackError" :sub-title="current.file.name" class="viewer-result" />
            <video
              v-else-if="videoPlaybackSrc"
              :key="videoPlaybackSrc"
              :src="videoPlaybackSrc"
              controls
              autoplay
              playsinline
              class="viewer-media viewer-video"
              @error="onMediaError"
            />
          </div>
        </template>
      </div>

      <MediaViewerFilmstrip
        v-if="flatFiles.length > 0 && !eraseMode && !restoreMode"
        :files="flatFiles"
        :current-index="currentIndex"
        :can-prev="canPrev"
        :can-next="canNext"
        @select="goToIndex"
        @prev="prev"
        @next="next"
      />
    </div>
  </Teleport>
</template>

<style scoped lang="scss">
.viewer-overlay {
  position: fixed;
  /* Web 下 --cs-shell-bar-height 为 0；CS 避开 ToolsBar，不盖窗口拖拽/关闭 */
  top: var(--cs-shell-bar-height, 0px);
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 1500;
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
  /* 相册灯箱深底衬媒体，避免浅罩抢对比 */
  background: var(--color-bg-spotlight);
  /* 内容区只相对灯箱顶栏 / 底栏预留；左右切已并入胶片条 */
  --viewer-side-gutter: 16px;
  --viewer-top-gutter: 52px;
  --viewer-bottom-gutter: 80px; /* 胶片条 + 两侧导航 */
  /* 媒体上限 = 灯箱可视区（已扣 CS 顶栏）减去灯箱自身顶/底操作区 */
  --viewer-media-max-w: calc(100vw - 2 * var(--viewer-side-gutter));
  --viewer-media-max-h: calc(100vh - var(--cs-shell-bar-height, 0px) - var(--viewer-top-gutter) - var(--viewer-bottom-gutter));
}
.viewer-top-toolbar {
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  z-index: 2;
  height: var(--viewer-top-gutter);
  pointer-events: none;
}
.viewer-top-toolbar__center {
  position: absolute;
  top: 8px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  pointer-events: auto;
}
.viewer-top-toolbar__zoom:empty {
  display: none;
}
.viewer-top-toolbar__extra {
  display: flex;
  align-items: center;
  min-height: 36px;
  padding: 2px 4px;
  border-radius: 8px;
  background: var(--color-overlay-hover);
  backdrop-filter: blur(6px);

  :deep(.ant-btn) {
    color: var(--color-text-secondary);
    &:hover:not(:disabled) {
      color: var(--color-text-light-solid);
      background: var(--color-fill);
    }
  }

}
/* 关闭仍在右上角原位（top 12 / right 16 / 40 圆钮），仅 DOM 归入顶栏 */
.viewer-top-toolbar__close {
  position: absolute;
  top: 8px;
  right: 16px;
  width: 36px;
  height: 36px;
  pointer-events: auto;
  background: var(--color-overlay-hover);
  color: var(--color-text-secondary);

  &:hover {
    background: var(--color-fill);
    color: var(--color-text-light-solid);
  }
}
.viewer-zoom-wrap {
  width: 100%;
  height: 100%;
}

.erase-media-wrap,
.restore-media-wrap {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;

  &.is-erase {
    width: 100%;
    height: 100%;
  }
}

.erase-lasso {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  touch-action: none;
  /* 笔杆约蚂蚁线(1.5)的 2.5 倍宽；热点在左下笔尖 */
  cursor: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20' viewBox='0 0 20 20'%3E%3Cpath d='M4 16.5 L15.5 4' stroke='%231f1f1f' stroke-width='4.2' stroke-linecap='round'/%3E%3Cpath d='M4 16.5 L15.5 4' stroke='%23f5f5f5' stroke-width='2.6' stroke-linecap='round'/%3E%3Ccircle cx='4' cy='16.5' r='2' fill='%23ff7875' stroke='%231f1f1f' stroke-width='0.7'/%3E%3C/svg%3E") 4 17, crosshair;

  /* 抓手开启：事件穿透到缩放层拖动画布 */
  &.is-pan-tool {
    pointer-events: none;
    cursor: grab;
  }
}
.viewer-content {
  width: calc(100vw - 2 * var(--viewer-side-gutter));
  max-width: calc(100vw - 2 * var(--viewer-side-gutter));
  height: calc(100vh - var(--cs-shell-bar-height, 0px) - var(--viewer-top-gutter) - var(--viewer-bottom-gutter));
  max-height: calc(100vh - var(--cs-shell-bar-height, 0px) - var(--viewer-top-gutter) - var(--viewer-bottom-gutter));
  margin-top: var(--viewer-top-gutter);
  margin-bottom: var(--viewer-bottom-gutter);
  display: flex;
  align-items: center;
  justify-content: center;
  overflow: hidden;
}
.viewer-info-tip {
  max-width: 320px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.viewer-info-tip__row {
  display: flex;
  align-items: flex-start;
  gap: 0;
  line-height: 1.4;
  word-break: break-all;
}
.viewer-info-tip__label {
  /* 固定宽右对齐，冒号纵向齐平（最长「所在目录」/「拍摄时间」+ 冒号） */
  flex: 0 0 5em;
  width: 5em;
  text-align: right;
  opacity: 0.85;
}
.viewer-info-tip__value {
  flex: 1 1 auto;
  min-width: 0;
}
.viewer-media {
  /* 上限 = 内容区；宽高 auto + contain → 等比缩放入框，不裁切 */
  max-width: var(--viewer-media-max-w);
  max-height: var(--viewer-media-max-h);
  width: auto;
  height: auto;
  object-fit: contain;
  border-radius: 4px;
}
.viewer-img {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  max-width: var(--viewer-media-max-w);
  max-height: var(--viewer-media-max-h);

  /* CcImage 默认会把 img 拉满 100%，灯箱内改为 intrinsic + 上限，保证整图可见 */
  &.base-image,
  :deep(.base-image),
  :deep(.ant-image),
  :deep(.ant-image-img) {
    width: auto !important;
    height: auto !important;
    max-width: var(--viewer-media-max-w);
    max-height: var(--viewer-media-max-h);
    object-fit: contain;
  }
}
.viewer-result {
  padding: 24px 0;
  :deep(.ant-result-subtitle) {
    word-break: break-all;
    max-width: var(--viewer-media-max-w);
  }
}
.live-container {
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: var(--viewer-media-max-w);
  max-height: var(--viewer-media-max-h);

  /* 覆盖 LivePhotoPlayer 内遗留的 90vw/85vh，与内容区上限对齐 */
  :deep(.live-photo-player),
  :deep(.live-photo-frame),
  :deep(.live-photo-still),
  :deep(.live-photo-motion) {
    max-width: var(--viewer-media-max-w);
    max-height: var(--viewer-media-max-h);
  }

  :deep(.live-photo-still),
  :deep(.live-photo-motion) {
    width: auto;
    height: auto;
    object-fit: contain;
  }
}
.video-container {
  position: relative;
  display: flex;
  align-items: center;
  justify-content: center;
  max-width: var(--viewer-media-max-w);
  max-height: var(--viewer-media-max-h);
}

.video-prepare {
  position: absolute;
}
</style>
