/**
 * 相册右侧按年窗口挂载
 * 职责：首屏只挂最新年、滚到顶/底扩邻年、点轴/上下键切年、scroll 补偿
 * @note 列表新→旧，重载后滚顶即可见最新；边缘向下扩更早年
 * 适用：album/index.vue；discover 仍全库，本模块只管已挂载 yearKeys
 */
import type { ComputedRef, Ref } from "vue";
import {
  ALBUM_AXIS_UNKNOWN,
  albumYearKey,
  neighborYearKey,
  pickLatestYearKey,
  stepAlbumYear,
  type AlbumAxisYear
} from "./albumYearAxis";
import { findThumbPlacement, isThumbPlacementInViewport, type AlbumDayLayout } from "./albumDayLayout";
import type { MediaFile } from "./types";

/** 滚到顶/底约两行内触发邻年挂载 */
export const ALBUM_YEAR_EDGE_PX = 120;

export interface UseAlbumYearWindowOptions {
  /** 右侧已挂载年份；由页面创建以便先算 displayFiles / dayLayout */
  loadedYearKeys: Ref<string[]>;
  yearAxis: ComputedRef<AlbumAxisYear[]>;
  dayLayout: ComputedRef<AlbumDayLayout>;
  /** 全库筛选列表；灯箱退出定位用 */
  catalogFiles: ComputedRef<MediaFile[]>;
  displayFiles: ComputedRef<MediaFile[]>;
  scrollEl: Ref<HTMLElement | null>;
  scrollTop: Ref<number>;
  viewportHeight: Ref<number>;
  /** 图库筛选变化时重置窗口；null=全部图库 */
  libraryFilter: Ref<string | null>;
  /** 改拍摄时间 / 灯箱 / 重复清理打开时忽略年份快捷键 */
  captureRewriteOpen: Ref<boolean>;
  viewerOpen: Ref<boolean> | ComputedRef<boolean>;
  duplicateModalOpen: Ref<boolean>;
  /** 高亮年（可视区顶部日所属年） */
  activeYearKey: ComputedRef<string>;
}

/**
 * 年份挂载窗口与边缘扩年、键盘切年
 * @param options 轴 / 日布局 / 滚动容器与弹层开关
 */
export function useAlbumYearWindow(options: UseAlbumYearWindowOptions) {
  const {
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
  } = options;

  /** 邻年挂载中，避免滚动边缘连触发 */
  let yearLoadLocked = false;
  /** 程序化滚底后短暂忽略边缘扩年，避免首屏钉底立刻挂上下一年 */
  let suppressEdgeUntil = 0;
  function sortLoadedYearKeysAsc(keys: string[]): string[] {
    return [...keys].sort((a, b) => {
      if (a === ALBUM_AXIS_UNKNOWN) return 1;
      if (b === ALBUM_AXIS_UNKNOWN) return -1;
      return a.localeCompare(b);
    });
  }

  /** 只挂最新一年；不滚屏（筛图库、轴变化等） */
  function resetYearWindowToLatest() {
    const latest = pickLatestYearKey(yearAxis.value);
    loadedYearKeys.value = latest ? [latest] : [];
  }

  /** 全库数据重载后：挂最新年并滚顶（新内容在列表顶部） */
  function onGalleryDataReloaded() {
    resetYearWindowToLatest();
    scrollAlbumToTop();
  }

  function applyScrollWithClamp(next: number): boolean {
    const el = scrollEl.value;
    if (!el || el.clientHeight <= 0) return false;
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const clamped = Math.min(max, Math.max(0, next));
    el.scrollTop = clamped;
    scrollTop.value = clamped;
    return true;
  }

  function scheduleScrollApply(apply: () => boolean) {
    nextTick(() => {
      if (apply()) return;
      requestAnimationFrame(() => {
        if (apply()) return;
        requestAnimationFrame(apply);
      });
    });
  }

  /**
   * 图库 scroll 容器 v-if 重挂（如切文件模式再回来）
   * @param restoreScrollTop 离开图库前记录的 scrollTop；无记忆则不滚屏
   */
  function onGalleryScrollHostRemount(restoreScrollTop?: number | null) {
    suppressEdgeUntil = Date.now() + 500;

    if (restoreScrollTop == null || !Number.isFinite(restoreScrollTop)) return;

    const target = restoreScrollTop;
    scheduleScrollApply(() => applyScrollWithClamp(target));
  }

  function scrollAlbumToTop() {
    suppressEdgeUntil = Date.now() + 500;
    const el = scrollEl.value;
    if (!el) return;
    el.scrollTop = 0;
    scrollTop.value = 0;
  }

  /** 按布局坐标滚到缩略图，尽量居中 */
  function scrollToThumbPlacement(top: number, height: number) {
    suppressEdgeUntil = Date.now() + 500;
    const el = scrollEl.value;
    if (!el) return;
    const viewH = viewportHeight.value || el.clientHeight;
    const ideal = top - Math.max(0, (viewH - height) / 2);
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    const next = Math.min(max, Math.max(0, ideal));
    el.scrollTop = next;
    scrollTop.value = next;
  }

  /**
   * 灯箱退出后滚回当前文件（预览内切图后仍对准最后一张）
   * 未挂载年份时先切到该年再按布局坐标滚动
   */
  async function revealFilePath(filePath: string) {
    const file = catalogFiles.value.find(item => item.path === filePath);
    if (!file) return;
    const yearKey = albumYearKey(file);
    const yearAlreadyLoaded = loadedYearKeys.value.includes(yearKey);
    if (!yearAlreadyLoaded) {
      loadedYearKeys.value = [yearKey];
    }
    await nextTick();
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const placement = findThumbPlacement(dayLayout.value, filePath);
        if (!placement) return;
        const el = scrollEl.value;
        const viewH = viewportHeight.value || el?.clientHeight || 0;
        const st = el?.scrollTop ?? scrollTop.value;
        if (yearAlreadyLoaded && isThumbPlacementInViewport(placement, st, viewH)) return;
        scrollToThumbPlacement(placement.top, placement.height);
      });
    });
  }

  /**
   * 点击 / 键盘切到某年：只挂该年，滚到该年段顶部
   */
  function focusYear(yearKey: string) {
    if (!yearKey || !yearAxis.value.some(year => year.key === yearKey)) return;
    loadedYearKeys.value = [yearKey];
    nextTick(() => scrollAlbumToTop());
  }

  /** 顶缘：向列表上方挂更新的一年，并补偿 scrollTop */
  async function loadNewerYearAtTop() {
    if (yearLoadLocked) return;
    const keys = sortLoadedYearKeysAsc(loadedYearKeys.value);
    const newest = keys[keys.length - 1];
    if (!newest) return;
    const newer = neighborYearKey(yearAxis.value, newest, -1);
    if (!newer || loadedYearKeys.value.includes(newer)) return;
    yearLoadLocked = true;
    const beforeHeight = dayLayout.value.totalHeight;
    loadedYearKeys.value = sortLoadedYearKeysAsc([...loadedYearKeys.value, newer]);
    await nextTick();
    const added = dayLayout.value.totalHeight - beforeHeight;
    const el = scrollEl.value;
    if (el && added > 0) {
      el.scrollTop += added;
      scrollTop.value = el.scrollTop;
    }
    yearLoadLocked = false;
  }

  /** 底缘：向列表下方挂更旧的一年 */
  async function loadOlderYearAtBottom() {
    if (yearLoadLocked) return;
    const keys = sortLoadedYearKeysAsc(loadedYearKeys.value);
    const oldest = keys[0];
    if (!oldest) return;
    const older = neighborYearKey(yearAxis.value, oldest, 1);
    if (!older || loadedYearKeys.value.includes(older)) return;
    yearLoadLocked = true;
    loadedYearKeys.value = sortLoadedYearKeysAsc([older, ...loadedYearKeys.value]);
    await nextTick();
    yearLoadLocked = false;
  }

  /**
   * 上下键只切年份（改挂载窗口）
   * 目录树、弹层里的方向键留给控件自己
   */
  function shouldIgnoreYearKey(event: KeyboardEvent): boolean {
    if (event.altKey || event.ctrlKey || event.metaKey) return true;
    if (captureRewriteOpen.value || viewerOpen.value || duplicateModalOpen.value) return true;
    const el = event.target;
    if (!(el instanceof HTMLElement)) return false;
    return !!el.closest("input, textarea, select, [contenteditable='true'], .ant-select, .ant-picker, .ant-modal, .ant-drawer, .ant-dropdown");
  }

  function onAlbumYearKey(event: KeyboardEvent) {
    if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
    if (shouldIgnoreYearKey(event) || yearAxis.value.length === 0) return;
    const delta = event.key === "ArrowUp" ? -1 : 1;
    const next = stepAlbumYear(yearAxis.value, activeYearKey.value || loadedYearKeys.value[0] || "", delta);
    if (!next) return;
    event.preventDefault();
    focusYear(next.key);
  }

  watch(libraryFilter, () => {
    resetYearWindowToLatest();
  });

  /** 目录或元数据变化导致年份表变了时，丢掉已不存在的挂载年 */
  watch(yearAxis, years => {
    if (years.length === 0) {
      loadedYearKeys.value = [];
      return;
    }
    const alive = new Set(years.map(year => year.key));
    const kept = loadedYearKeys.value.filter(key => alive.has(key));
    if (kept.length === 0) resetYearWindowToLatest();
    else if (kept.length !== loadedYearKeys.value.length) loadedYearKeys.value = kept;
  });

  /** 滚到顶/底挂邻年 */
  watch(scrollTop, () => {
    const el = scrollEl.value;
    if (!el || yearLoadLocked || displayFiles.value.length === 0) return;
    if (Date.now() < suppressEdgeUntil) return;
    if (scrollTop.value <= ALBUM_YEAR_EDGE_PX) void loadNewerYearAtTop();
    const distanceBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    if (distanceBottom <= ALBUM_YEAR_EDGE_PX) void loadOlderYearAtBottom();
  });

  return {
    resetYearWindowToLatest,
    onGalleryDataReloaded,
    focusYear,
    revealFilePath,
    onAlbumYearKey,
    onGalleryScrollHostRemount,
    yearEdgePx: ALBUM_YEAR_EDGE_PX
  };
}
