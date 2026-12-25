<!--
  相册主页 — 图库 / 文件资源双模式
  职责：扫描根目录；图库模式按日宫格+图库筛+年份轴；文件模式面包屑+当前目录列表；两模式可切换
  主流程：discover 全库 → 图库筛（仅图库模式）→ 宫格挂最新年或 cwd 列表；
  keep-alive：离开本页保留列表与滚动；回前台 scan(false) 按 dirty 决定是否重扫，已有列表时静默更新
  首启：未设根目录时可先选保存目录；备份入口在 iCloud 主页；本页可返回 iCloud
  开发者档位：工具栏「更多」提供修改拍摄时间 / 批量删除；右键仅保留在资源管理器中显示
-->
<script setup lang="ts">
import $feedback from "@/utils/feedback";
import { dateUtil } from "@llcz/common";
import { open } from "@tauri-apps/plugin-dialog";
import { deleteAlbumLocal, getAlbumSettings, revealAlbumInExplorer, saveAlbumSettings, type AlbumPathRename } from "@/api/album";
import { getLicenseState, isDeveloperLicense } from "@/api/license";
import { useCsSettingsModal } from "@/composables/useCsSettingsModal";
import { isTauri } from "@/utils/tauri";
import { diagError } from "@/utils/diag";
import AlbumThumbCard from "./components/AlbumThumbCard.vue";
import AlbumFileBrowser from "./components/AlbumFileBrowser.vue";
import AlbumListHeader from "./components/AlbumListHeader.vue";
import CaptureAtRewriteModal from "./components/CaptureAtRewriteModal.vue";
import AlbumYearAxis from "./components/AlbumYearAxis.vue";
import {
  albumDirExists,
  buildAlbumBreadcrumb,
  buildAlbumDirIndex,
  collectMediaUnderDir,
  listAlbumCwd,
  normalizeAlbumRelDir,
  type AlbumRelDir
} from "./albumFileBrowser";
import { collectLibraryOptions, matchesLibrary } from "./albumLibrary";
import { buildAlbumYearAxis, filterFilesByYearKeys } from "./albumYearAxis";
import { buildAlbumDayLayout, DAY_HEADER_HEIGHT, findDaySectionAt, sliceVisibleDayLayout } from "./albumDayLayout";
import MediaViewer from "./components/MediaViewer.vue";
import DuplicateCleanupModal from "./components/DuplicateCleanupModal.vue";
import { ALBUM_LAYOUT, computeAlbumGridLayout } from "./albumLayout";
import { useAlbumModeSelect, type AlbumViewMode } from "./useAlbumModeSelect";
import { useAlbumScan } from "./useAlbumScan";
import { ALBUM_YEAR_EDGE_PX, useAlbumYearWindow } from "./useAlbumYearWindow";
import { useVirtualScrollViewport } from "./useVirtualScrollViewport";
import type { MediaFile, MediaGroup } from "./types";

defineOptions({ name: "AlbumGallery" });

const router = useRouter();
const route = useRoute();

const VIEW_MODE_STORAGE_KEY = "album.viewMode";

/** CS 桌面端才支持 opener 打开本地目录 */
const inTauri = isTauri();
/** 开发者档位才显示本地批量入口；按激活码类型，不看 debug 构建 */
const showDeveloperMore = ref(false);
const { open: openCsSettings } = useCsSettingsModal();

const groups = ref<MediaGroup[]>([]);
const rootDir = ref("");
/**
 * 首屏尚未判定根目录 / 完成首次扫描。
 * rootDir、loading 初始都是空/假，若不单独门禁，刷新会先闪「先选保存目录」，
 * 读完设置后、scan 置 loading 前又会闪「目录里还没有照片」。
 */
const bootstrapping = ref(true);
const { gridGap: GAP, gridPadding: GRID_PADDING, bufferRows: BUFFER_ROWS } = ALBUM_LAYOUT;
const viewerState = ref<{ groupIdx: number; fileIdx: number } | null>(null);
const duplicateModalOpen = ref(false);

/**
 * 读取上次切换过的浏览模式
 * @returns gallery / files；未写入或无法读取时默认 files
 * @note 仅接受已记住的合法值，避免旧默认 gallery 覆盖「从未选过」的首次打开
 */
function readStoredViewMode(): AlbumViewMode {
  try {
    const stored = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    // 仅记住用户亲手切换过的模式；从未选过时默认文件列表
    if (stored === "gallery" || stored === "files") return stored;
    return "files";
  } catch {
    return "files";
  }
}

const viewMode = ref<AlbumViewMode>(readStoredViewMode());

/** 文件模式当前目录（`.` = 相册根） */
const cwdRel = ref<AlbumRelDir>(".");

/**
 * 图库筛选（null=全部图库；仅图库模式展示与生效）
 * allow-clear 会把 a-select 写成 undefined；matchesLibrary 只认 null 为全部，须收回 null
 */
const libraryFilter = ref<string | null>(null);
watch(
  libraryFilter,
  value => {
    if (value == null && libraryFilter.value !== null) libraryFilter.value = null;
  },
  { flush: "sync" }
);
/** 改拍摄时间弹窗（开发者「更多」入口） */
const captureRewriteOpen = ref(false);
/**
 * 右侧已挂载的年份（升序存储；列表展示新→旧）
 * discover 仍全库；宫格只渲染这些年。首屏只有最新一年
 */
const loadedYearKeys = ref<string[]>([]);

/** path → groups 内 MediaFile 对象，缩略图就绪事件 O(1) 写回 */
const pathIndex = computed(() => {
  const map = new Map<string, MediaFile>();
  for (const g of groups.value) {
    for (const f of g.files) {
      map.set(f.path, f);
    }
  }
  return map;
});

/** 相册根下全部媒体（各目录 group 扁平合并） */
const allMediaFiles = computed<MediaFile[]>(() => groups.value.flatMap(g => g.files));

/** 图库下拉：当前已入库文件按 (origin, originAccount) 去重 */
const librarySelectOptions = computed(() => collectLibraryOptions(allMediaFiles.value));

/**
 * 拍摄时间排序键：可解析 captureAt → ms；空/不可解析 → null（不用 modified）
 * 宫格排序唯一真源在前端：与筛选同处；Rust discover 不再排拍摄序
 */
function mediaTimeSortKey(file: MediaFile): number | null {
  const raw = file.captureAt?.trim();
  if (raw) {
    const d = dateUtil(raw);
    if (d.isValid()) return d.valueOf();
  }
  return null;
}

/** 图库模式：仅图库筛（文件模式另用全库索引，无图库筛） */
function matchesGalleryFilter(file: MediaFile): boolean {
  return matchesLibrary(file, libraryFilter.value);
}

/** 图库过滤 + 拍摄时间降序新→旧；无拍摄时间沉底再比文件名 */
const filteredFiles = computed<MediaFile[]>(() => {
  return [...allMediaFiles.value].filter(matchesGalleryFilter).sort((a, b) => {
    const ta = mediaTimeSortKey(a);
    const tb = mediaTimeSortKey(b);
    if (ta != null && tb != null) {
      if (ta !== tb) return tb - ta;
      return a.name.localeCompare(b.name);
    }
    if (ta != null) return -1;
    if (tb != null) return 1;
    return a.name.localeCompare(b.name);
  });
});

/** 文件模式：扫描索引派生的目录树（全库、不做图库筛） */
const dirIndex = computed(() => buildAlbumDirIndex(allMediaFiles.value));
const cwdListing = computed(() => listAlbumCwd(dirIndex.value, cwdRel.value));
const cwdFolders = computed(() => cwdListing.value.folders);
const cwdFiles = computed(() => cwdListing.value.files);
const fileBreadcrumbs = computed(() => buildAlbumBreadcrumb(cwdRel.value));

/** 当前模式用于统计 / 灯箱邻接的媒体列表 */
const activeMediaFiles = computed(() => (viewMode.value === "gallery" ? filteredFiles.value : cwdFiles.value));

/**
 * 当前列表统计：合计 + 图 / 视频 / 实况
 */
const filteredStats = computed(() => {
  let image = 0;
  let video = 0;
  let live = 0;
  for (const f of activeMediaFiles.value) {
    if (f.kind === "video") video += 1;
    else if (f.kind === "livephoto") live += 1;
    else image += 1;
  }
  return { total: activeMediaFiles.value.length, image, video, live };
});

const filteredStatsText = computed(() => {
  const s = filteredStats.value;
  return `合计 ${s.total} · 图片 ${s.image} · 视频 ${s.video} · 实况 ${s.live}`;
});

/** Viewer 单组，与当前模式列表一致，避免索引错位 */
const viewerGroups = computed<MediaGroup[]>(() => {
  if (activeMediaFiles.value.length === 0) return [];
  return [
    {
      dirName: viewMode.value === "gallery" ? "全部" : (fileBreadcrumbs.value.at(-1)?.title ?? "当前文件夹"),
      dirPath: rootDir.value || ".",
      relPath: viewMode.value === "gallery" ? "." : cwdRel.value,
      files: activeMediaFiles.value
    }
  ];
});

/** cwd 被扫描结果掏空时退回根，避免停在幽灵路径 */
watch(dirIndex, index => {
  if (!albumDirExists(index, cwdRel.value)) cwdRel.value = ".";
});

/** 右键：在资源管理器中显示并选中该文件 */
async function onRevealInExplorer(file: MediaFile) {
  if (!inTauri) {
    $feedback.message.warning("仅桌面端可打开资源管理器");
    return;
  }
  try {
    await revealAlbumInExplorer(file.path);
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "在资源管理器中显示失败");
  }
}

async function loadSettings() {
  try {
    const settings = await getAlbumSettings();
    rootDir.value = settings.rootDir || "";
  } catch (e) {
    diagError("album.scan: failed to load settings: " + String(e));
  }
}

/** 空态引导：保存根目录后回到当前页并触发扫描 */
async function openAlbumSettingsFromEmpty() {
  openCsSettings({
    onSaved: async () => {
      await loadSettings();
      if (rootDir.value) {
        await scan();
      }
    }
  });
}

/**
 * 首启直接选保存目录并扫描，不必先翻设置里的 Hidden / 共享图库
 * @note 非桌面端没有目录对话框，仍走设置弹窗
 */
async function pickAlbumRootFromEmpty() {
  if (!inTauri) {
    await openAlbumSettingsFromEmpty();
    return;
  }
  try {
    const selected = await open({ directory: true, multiple: false, title: "选择保存目录" });
    if (typeof selected !== "string" || !selected.trim()) return;
    await saveAlbumSettings({ rootDir: selected.trim() });
    await loadSettings();
    if (rootDir.value) await scan();
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "保存目录失败");
  }
}

function goIcloudHome() {
  void router.push("/album/icloud");
}

// ===== 按日分组虚拟滚动：只挂已加载年份；边缘再扩邻年 =====
const scrollEl = ref<HTMLElement | null>(null);
const galleryVirtualScroll = useVirtualScrollViewport(scrollEl);
const containerWidth = galleryVirtualScroll.viewportWidth;
const viewportHeight = galleryVirtualScroll.viewportHeight;
const scrollTop = galleryVirtualScroll.scrollTop;

/** 右侧照片墙内容区宽度 − 左右 padding；左侧年份轴在 scroll 外面，不占这份宽度 */
const gridAvailWidth = computed(() => Math.max(0, containerWidth.value - GRID_PADDING * 2));
const gridLayout = computed(() => computeAlbumGridLayout(gridAvailWidth.value));
const cols = computed(() => gridLayout.value.cols);
const thumbSize = computed(() => gridLayout.value.thumbSize);
const rowHeight = computed(() => gridLayout.value.rowHeight);

/** 图库全库筛选结果；左侧轴用这份，不随年份窗口变 */
const catalogFiles = computed<MediaFile[]>(() => filteredFiles.value);
const yearAxis = computed(() => buildAlbumYearAxis(catalogFiles.value));

/** 右侧当前挂载年份内的媒体 */
const displayFiles = computed(() => filterFilesByYearKeys(catalogFiles.value, loadedYearKeys.value));

const dayLayout = computed(() => buildAlbumDayLayout(displayFiles.value, cols.value, thumbSize.value, GAP));
const totalHeight = computed(() => dayLayout.value.totalHeight);
const thumbPlacements = computed(() => dayLayout.value.placements);

/** 高亮：可视区顶部落在哪一天所属年 */
const activeYearKey = computed(() => findDaySectionAt(dayLayout.value, scrollTop.value)?.yearKey ?? "");

const viewerOpen = computed(() => !!viewerState.value);

const { onGalleryDataReloaded, focusYear, revealFilePath, onAlbumYearKey, onGalleryScrollHostRemount } = useAlbumYearWindow({
  loadedYearKeys,
  yearAxis,
  dayLayout,
  catalogFiles,
  displayFiles,
  scrollEl,
  scrollTop,
  viewportHeight,
  libraryFilter,
  captureRewriteOpen,
  viewerOpen,
  duplicateModalOpen,
  activeYearKey
});

const { loading, error, scanProgressPercent, scanProgressLabel, thumbsGenerating, showFullPageScanProgress, scan, bindScanListeners, cancelScan } =
  useAlbumScan({
    rootDir,
    groups,
    pathIndex,
    onScanComplete: onGalleryDataReloaded
  });

/** 图库框选宿主：thumb-canvas */
const canvasEl = ref<HTMLElement | null>(null);

const {
  intent,
  selectMode,
  selectedPaths,
  marqueeStyle,
  marqueeActive,
  isSelected,
  isFolderSelected,
  enterIntent,
  exitIntent,
  removePaths,
  remapPaths,
  toggleGalleryPath,
  onGalleryPointerDown,
  onGalleryDragStart,
  toggleFilePath,
  toggleFolder,
  setCwdAllSelected
} = useAlbumModeSelect({
  viewMode,
  galleryFiles: displayFiles,
  galleryPlacements: thumbPlacements,
  allFiles: allMediaFiles,
  dirIndex,
  cwdFolders,
  cwdFiles
});

/** 离开图库前记录滚动，避免 v-if 重挂后多次钉底导致位置漂移 */
let galleryScrollBeforeFiles: number | null = null;

/** 模式切换：记忆偏好并清空意图（批量入口已摘） */
watch(viewMode, (mode, prev) => {
  try {
    localStorage.setItem(VIEW_MODE_STORAGE_KEY, mode);
  } catch {
    /* 隐私模式等写失败可忽略 */
  }
  exitIntent();
  if (prev === "gallery" && mode === "files") {
    galleryScrollBeforeFiles = scrollTop.value;
  }
  if (mode === "gallery") {
    const restore = galleryScrollBeforeFiles;
    galleryScrollBeforeFiles = null;
    onGalleryScrollHostRemount(restore);
  }
});

watch(libraryFilter, () => {
  if (viewMode.value === "gallery") exitIntent();
});

watch(cwdRel, () => {
  if (viewMode.value === "files") exitIntent();
});

function navigateFileCwd(relPath: AlbumRelDir) {
  cwdRel.value = normalizeAlbumRelDir(relPath);
}

function onFileEnterFolder(relPath: string) {
  navigateFileCwd(relPath);
}

/** 右侧单按钮：在图库 / 文件之间切换 */
function toggleViewMode() {
  viewMode.value = viewMode.value === "gallery" ? "files" : "gallery";
}

const viewModeToggleTitle = computed(() => (viewMode.value === "gallery" ? "切换到文件模式" : "切换到图库模式"));

const viewModeToggleIcon = computed(() => (viewMode.value === "gallery" ? "ant-design:folder-outlined" : "ant-design:appstore-outlined"));
/** 可开意图的媒体数：图库=当前图库筛结果；文件=cwd 含子树 */
const intentCatalogCount = computed(() =>
  viewMode.value === "gallery" ? catalogFiles.value.length : collectMediaUnderDir(dirIndex.value, cwdRel.value).length
);

const selectedFiles = computed(() => selectedPaths.value.map(p => pathIndex.value.get(p)).filter((f): f is MediaFile => !!f));
const selectedCount = computed(() => selectedPaths.value.length);
const activeIntentLabel = computed(() => {
  if (intent.value === "captureAt") return `修改拍摄时间 (${selectedCount.value})`;
  if (intent.value === "delete") return `批量删除 (${selectedCount.value})`;
  return "";
});
const batchDeleting = ref(false);

function onBatchMenuClick(key: "captureAt" | "delete") {
  enterIntent(key);
}

function onActiveIntentClick() {
  if (intent.value === "captureAt") {
    if (selectedCount.value === 0) {
      $feedback.message.warning("请先勾选要修改拍摄时间的照片");
      return;
    }
    captureRewriteOpen.value = true;
    return;
  }
  if (intent.value === "delete") void confirmBatchDeleteLocal();
}

function removeFilesFromGroups(removedPaths: Set<string>) {
  groups.value = groups.value.map(g => ({
    ...g,
    files: g.files.filter(f => !removedPaths.has(f.path))
  }));
}

function collectDeleteDiskPaths(files: MediaFile[]): string[] {
  const paths: string[] = [];
  for (const file of files) {
    paths.push(file.path);
    if (file.videoPath?.trim()) paths.push(file.videoPath);
  }
  return paths;
}

async function confirmBatchDeleteLocal() {
  if (!isTauri()) return;
  const files = selectedFiles.value;
  if (files.length === 0) {
    $feedback.message.warning("请先勾选要删除的照片");
    return;
  }
  try {
    await $feedback.confirm(`将从磁盘删除所选 ${files.length} 项。`, {
      title: "批量删除本地文件？",
      okText: "删除"
    });
  } catch {
    return;
  }
  if (batchDeleting.value) return;
  batchDeleting.value = true;
  try {
    const mediaPaths = files.map(f => f.path);
    await deleteAlbumLocal(collectDeleteDiskPaths(files));
    removeFilesFromGroups(new Set(mediaPaths));
    removePaths(mediaPaths);
    $feedback.message.success(`已删除 ${files.length} 项本地文件`);
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "删除失败");
  } finally {
    batchDeleting.value = false;
  }
}

function onCaptureAtSaved(renames: AlbumPathRename[] = []) {
  remapPaths(renames);
}

function onThumbToggle(file: MediaFile) {
  toggleGalleryPath(file.path);
}

function onAlbumPointerDown(event: PointerEvent) {
  const scroll = scrollEl.value;
  const canvas = canvasEl.value;
  if (!scroll || !canvas) return;
  onGalleryPointerDown(event, { scrollEl: scroll, canvasEl: canvas });
}

function onFileToggle(file: MediaFile) {
  toggleFilePath(file.path);
}

function onFileToggleFolder(relPath: string) {
  toggleFolder(relPath);
}

/** 文件列表表头全选：写入当前层全部文件夹/文件键 */
function onFileCheckAll(checked: boolean) {
  setCwdAllSelected(checked);
}

const bufferPx = computed(() => Math.max(ALBUM_YEAR_EDGE_PX, BUFFER_ROWS * rowHeight.value));
const visibleSlice = computed(() => sliceVisibleDayLayout(dayLayout.value, scrollTop.value, viewportHeight.value, bufferPx.value));
const visibleSections = computed(() => visibleSlice.value.sections);
const visiblePlacements = computed(() => visibleSlice.value.placements);

function openViewer(file: MediaFile) {
  const fi = activeMediaFiles.value.findIndex(f => f.path === file.path);
  if (fi >= 0) {
    viewerState.value = { groupIdx: 0, fileIdx: fi };
  }
}

/** 灯箱关闭：图库模式滚回宫格；文件模式保持 cwd */
function onViewerClose(filePath?: string) {
  viewerState.value = null;
  if (filePath && viewMode.value === "gallery") void revealFilePath(filePath);
}

/** 擦除另存：并入当前列表并打开新文件 */
function onErasedSaved(file: MediaFile) {
  const rel = (file.relDir ?? ".").trim() || ".";
  let group = groups.value.find(g => g.relPath === rel || g.dirName === rel);
  if (!group) {
    group = groups.value[0];
    if (!group) {
      groups.value = [{ dirName: rel === "." ? "根目录" : rel, dirPath: "", relPath: rel, files: [file] }];
    } else {
      group.files = [file, ...group.files];
    }
  } else if (!group.files.some(f => f.path === file.path)) {
    group.files = [file, ...group.files];
  }
  viewerState.value = null;
  nextTick(() => openViewer(file));
}

function onDuplicatesDeleted() {
  void scan(true);
}

function placementStyle(item: { left: number; top: number; width: number; height: number }): Record<string, string> {
  return {
    left: `${item.left}px`,
    top: `${item.top}px`,
    width: `${item.width}px`,
    height: `${item.height}px`
  };
}

function dayHeaderStyle(headerTop: number): Record<string, string> {
  return {
    top: `${headerTop}px`,
    height: `${DAY_HEADER_HEIGHT}px`
  };
}

let unbindScanListeners: (() => void) | undefined;
/** 首次挂载完成前，onActivated 不重复扫（keep-alive 首次进入会先 mounted 再 activated） */
const albumPageReady = ref(false);

/** 年份快捷键仅图库模式 */
function onAlbumKey(event: KeyboardEvent) {
  if (viewMode.value !== "gallery") return;
  onAlbumYearKey(event);
}

/** 读取开发者档位；失败时隐藏「更多」，避免无授权露出批量入口 */
function refreshDeveloperLicense() {
  getLicenseState()
    .then(state => {
      showDeveloperMore.value = isDeveloperLicense(state);
    })
    .catch(() => {
      showDeveloperMore.value = false;
    });
}

onMounted(async () => {
  // 不 await：启动校验未命中缓存时可能走网络，避免拖慢扫描监听注册
  refreshDeveloperLicense();
  unbindScanListeners = await bindScanListeners();

  if (route.query.view === "gallery") {
    viewMode.value = "gallery";
  }

  try {
    await loadSettings();
    if (rootDir.value) {
      await scan(route.query.view === "gallery");
    }
  } finally {
    bootstrapping.value = false;
    albumPageReady.value = true;
  }
});

onActivated(() => {
  window.addEventListener("keydown", onAlbumKey);
  if (!albumPageReady.value) return;
  refreshDeveloperLicense();
  void (async () => {
    await loadSettings();
    if (rootDir.value) {
      // dirty / 根目录变化时 Rust 会 discover；干净则 cache_hit。已有列表时不拆画面
      await scan(false, true);
    }
  })();
});

onDeactivated(() => {
  window.removeEventListener("keydown", onAlbumKey);
  // 不 cancelScan：切回 iCloud 时让后台缩略图/代理继续跑完
});

onBeforeUnmount(() => {
  window.removeEventListener("keydown", onAlbumKey);
  unbindScanListeners?.();
  cancelScan();
});
</script>

<template>
  <div class="album-page">
    <!-- 设置未回、扫描未起时走同一套 loading，避免把「目录未知」画成「未选目录」 -->
    <div v-if="bootstrapping || loading" class="state-panel state-loading">
      <a-spin size="large" />
      <p class="state-loading-tip">{{ bootstrapping && !loading ? "加载中..." : scanProgressLabel }}</p>
      <a-progress v-if="showFullPageScanProgress" :percent="scanProgressPercent" class="scan-progress" />
    </div>

    <a-result v-else-if="!rootDir" status="info" title="先选保存目录" class="state-panel">
      <template #subTitle>照片会保存到这个目录。选好后可返回 iCloud 主页登录下载。</template>
      <template #extra>
        <a-space>
          <a-button type="primary" @click="pickAlbumRootFromEmpty">选择保存目录</a-button>
          <a-button @click="openAlbumSettingsFromEmpty">更多设置</a-button>
        </a-space>
      </template>
    </a-result>

    <a-result v-else-if="error" status="error" :title="error" class="state-panel">
      <template #extra>
        <a-button type="primary" @click="scan(true)">重试</a-button>
      </template>
    </a-result>

    <a-empty v-else-if="groups.length === 0" class="state-panel">
      <template #description>
        <p>这个目录里还没有照片。</p>
        <p>返回 iCloud 主页登录后即可下载。</p>
        <a-button type="primary" class="empty-icloud-btn" @click="goIcloudHome">返回 iCloud</a-button>
      </template>
    </a-empty>

    <div v-else class="album-layout">
      <main class="album-main">
        <!-- 宫格视图没有表格，头部仍在内容上方；文件视图的头部放进 AlbumFileBrowser 的 vxe-grid top 插槽 -->
        <AlbumListHeader
          v-if="viewMode === 'gallery'"
          v-model:library-filter="libraryFilter"
          :view-mode="viewMode"
          :library-select-options="librarySelectOptions"
          :file-breadcrumbs="fileBreadcrumbs"
          :filtered-stats-text="filteredStatsText"
          :view-mode-toggle-title="viewModeToggleTitle"
          :view-mode-toggle-icon="viewModeToggleIcon"
          :loading="loading"
          :thumbs-generating="thumbsGenerating"
          :scan-progress-label="scanProgressLabel"
          :scan-progress-percent="scanProgressPercent"
          :show-developer-more="showDeveloperMore"
          :intent="intent"
          :active-intent-label="activeIntentLabel"
          :intent-catalog-count="intentCatalogCount"
          :batch-deleting="batchDeleting"
          :in-tauri="inTauri"
          @navigate="navigateFileCwd"
          @go-icloud="goIcloudHome"
          @toggle-view="toggleViewMode"
          @open-duplicates="duplicateModalOpen = true"
          @refresh="scan(true)"
          @batch-menu-click="onBatchMenuClick"
          @active-intent-click="onActiveIntentClick"
          @exit-intent="exitIntent"
        />
        <div v-if="viewMode === 'gallery'" class="album-body">
          <AlbumYearAxis v-if="yearAxis.length > 0" :years="yearAxis" :active-year-key="activeYearKey" @select="focusYear" />
          <div class="album-grid-wrap">
            <div ref="scrollEl" class="album-scroll" :class="{ 'is-marquee': marqueeActive }" @pointerdown="onAlbumPointerDown" @dragstart="onGalleryDragStart">
              <a-empty v-if="catalogFiles.length === 0" description="无匹配的媒体文件" class="state-empty-inline" />
              <div v-else ref="canvasEl" class="thumb-canvas" :style="{ height: totalHeight + 'px' }">
                <div v-for="section in visibleSections" :key="`day-${section.key}`" class="day-header" :style="dayHeaderStyle(section.headerTop)">
                  {{ section.label }}
                </div>
                <AlbumThumbCard
                  v-for="item in visiblePlacements"
                  :key="item.file.path"
                  :file="item.file"
                  :select-mode="selectMode"
                  :selected="isSelected(item.file.path)"
                  :style="placementStyle(item)"
                  @open="openViewer"
                  @toggle="onThumbToggle"
                />
                <div v-if="marqueeStyle" class="album-marquee" :style="marqueeStyle" />
              </div>
            </div>
          </div>
        </div>

        <AlbumFileBrowser
          v-else
          :folders="cwdFolders"
          :files="cwdFiles"
          :select-mode="selectMode"
          :is-selected="isSelected"
          :is-folder-selected="isFolderSelected"
          @enter-folder="onFileEnterFolder"
          @open="openViewer"
          @reveal="onRevealInExplorer"
          @toggle-file="onFileToggle"
          @toggle-folder="onFileToggleFolder"
          @check-all="onFileCheckAll"
        >
          <template #top>
            <AlbumListHeader
              v-model:library-filter="libraryFilter"
              :view-mode="viewMode"
              :library-select-options="librarySelectOptions"
              :file-breadcrumbs="fileBreadcrumbs"
              :filtered-stats-text="filteredStatsText"
              :view-mode-toggle-title="viewModeToggleTitle"
              :view-mode-toggle-icon="viewModeToggleIcon"
              :loading="loading"
              :thumbs-generating="thumbsGenerating"
              :scan-progress-label="scanProgressLabel"
              :scan-progress-percent="scanProgressPercent"
              :show-developer-more="showDeveloperMore"
              :intent="intent"
              :active-intent-label="activeIntentLabel"
              :intent-catalog-count="intentCatalogCount"
              :batch-deleting="batchDeleting"
              :in-tauri="inTauri"
              @navigate="navigateFileCwd"
              @go-icloud="goIcloudHome"
              @toggle-view="toggleViewMode"
              @open-duplicates="duplicateModalOpen = true"
              @refresh="scan(true)"
              @batch-menu-click="onBatchMenuClick"
              @active-intent-click="onActiveIntentClick"
              @exit-intent="exitIntent"
            />
          </template>
        </AlbumFileBrowser>
      </main>
    </div>

    <MediaViewer
      v-if="viewerState"
      :groups="viewerGroups"
      :initial-group-idx="viewerState.groupIdx"
      :initial-file-idx="viewerState.fileIdx"
      @close="onViewerClose"
      @erased-saved="onErasedSaved"
    />

    <DuplicateCleanupModal v-model:open="duplicateModalOpen" @deleted="onDuplicatesDeleted" />

    <CaptureAtRewriteModal v-model:open="captureRewriteOpen" :files="selectedFiles" @saved="onCaptureAtSaved" />
  </div>
</template>

<style scoped lang="scss">
.album-page {
  height: 100%;
  display: flex;
  flex-direction: column;
  /* 图库画布用壳层近黑，照片缩略图靠浮层灰托起，避免整页炭灰底 */
  background: var(--fill-color);
}

.album-layout {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  border-top: 1px solid var(--border-color);
}

.album-main {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.state-panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;

  :deep(.ant-empty-description) p {
    margin: 0;
  }

  /* 空态引导是主文案，用 secondary；antd 默认 description/subtitle 偏 tertiary，大面积黑底上会沉下去 */
  :deep(.ant-empty-description),
  :deep(.ant-result-subtitle) {
    color: var(--color-text-secondary);
  }
}

.state-loading {
  gap: 12px;
}

.state-loading-tip {
  margin: 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}

.scan-progress {
  width: min(320px, 80vw);
}

.empty-icloud-btn {
  margin-top: 12px;
}
.state-empty-inline {
  padding: 48px 0;
}

.album-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: row;
}

.album-grid-wrap {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.album-scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 8px;
  user-select: none;
  &.is-marquee {
    cursor: crosshair;
    user-select: none;
  }
  &::-webkit-scrollbar {
    width: 8px;
  }
  &::-webkit-scrollbar-thumb {
    background: var(--color-fill);
    border-radius: 4px;
  }
}

.thumb-canvas {
  position: relative;
  width: 100%;
}

.day-header {
  position: absolute;
  left: 0;
  right: 0;
  z-index: 1;
  display: flex;
  align-items: center;
  padding: 0 4px;
  font-size: 13px;
  font-weight: 600;
  color: var(--color-text-secondary);
  background: color-mix(in srgb, var(--bg-color) 92%, transparent);
  pointer-events: none;
  user-select: none;
}

.album-marquee {
  position: absolute;
  z-index: 4;
  box-sizing: border-box;
  border: 1px solid var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
  pointer-events: none;
}
</style>
