<!--
  相册文件资源模式主区（vxe-table + 意图勾选）
  职责：当前目录文件夹+媒体列表；小缩略图与名称/类型/拍摄时间/大小/尺寸；
  意图内用 checkbox 勾选当前层同级文件夹/文件（可多选）；执行时文件夹再展开媒体；禁止意图内进目录
  适用：album/index.vue「文件」模式
  @note 列表渲染交给 vxe-table 虚拟滚动；placements 只给框选几何命中
-->
<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { convertFileSrc } from "@tauri-apps/api/core";
import { useElementSize } from "@vueuse/core";
import dayjs from "dayjs";
import type { VxeTableEvents, VxeTableInstance } from "vxe-table";

import AlbumFolderGlyph from "./AlbumFolderGlyph.vue";
import AlbumThumbMedia from "./AlbumThumbMedia.vue";
import type { AlbumFileFolder } from "../albumFileBrowser";
import {
  buildAlbumFileGridItems,
  buildAlbumFileListLayout,
  FILE_LIST_ROW_H,
  FILE_LIST_THUMB,
  type AlbumFileGridItem,
  type AlbumFilePlacement
} from "../albumFileLayout";
import { marqueeStyleOnHost, queryVxeTableBodyWrapper } from "../vxeTableMarqueeHost";
import type { MediaFile } from "../types";

defineOptions({ name: "AlbumFileBrowser" });

const props = withDefaults(
  defineProps<{
    folders: AlbumFileFolder[];
    files: MediaFile[];
    /** 意图勾选态 */
    selectMode?: boolean;
    isSelected: (path: string) => boolean;
    /** 文件夹是否全选（含子孙）；仅未选/全选 */
    isFolderSelected: (relPath: string) => boolean;
    marqueeStyle?: Record<string, string> | null;
    marqueeActive?: boolean;
  }>(),
  {
    selectMode: false,
    marqueeStyle: null,
    marqueeActive: false
  }
);

const emit = defineEmits<{
  enterFolder: [relPath: string];
  open: [file: MediaFile];
  reveal: [file: MediaFile];
  toggleFile: [file: MediaFile];
  toggleFolder: [relPath: string];
  /** 表头全选当前层 */
  checkAll: [checked: boolean];
  /** 全量行坐标（供父页框选） */
  "update:placements": [placements: AlbumFilePlacement[]];
  pointerDown: [event: PointerEvent, host: { scrollEl: HTMLElement; canvasEl: HTMLElement }];
  dragStart: [event: DragEvent];
}>();

const wrapEl = ref<HTMLElement | null>(null);
const tableRef = ref<VxeTableInstance<AlbumFileGridItem> | null>(null);
const { width: wrapWidth } = useElementSize(wrapEl);

const gridItems = computed(() => buildAlbumFileGridItems(props.folders, props.files));

const fullLayout = computed(() => buildAlbumFileListLayout(gridItems.value, wrapWidth.value));

watch(
  () => fullLayout.value.placements,
  placements => emit("update:placements", placements),
  { immediate: true }
);

const coverUrls = computed(() => {
  const map = new Map<string, string>();
  for (const folder of props.folders) {
    const path = folder.cover?.thumbPath?.trim();
    if (path) map.set(folder.relPath, convertFileSrc(path));
  }
  return map;
});

/** 换目录 / 列表变化：滚回顶 */
watch(gridItems, () => {
  void tableRef.value?.clearScroll();
});

const marqueeOverlayStyle = computed(() => marqueeStyleOnHost(props.marqueeStyle, wrapEl.value, queryVxeTableBodyWrapper(wrapEl.value)));

/** 右键菜单锚点（相对视口） */
const fileMenuOpen = ref(false);
const fileMenuTarget = ref<MediaFile | null>(null);
const fileMenuAnchorStyle = ref<Record<string, string>>({ left: "0px", top: "0px" });

/** 空闲单击进目录；意图内改为勾选（禁止进目录） */
function onFolderClick(folder: AlbumFileFolder) {
  if (props.selectMode) {
    emit("toggleFolder", folder.relPath);
    return;
  }
  emit("enterFolder", folder.relPath);
}

/** 空闲单击预览；意图内改为勾选 */
function onFileClick(file: MediaFile) {
  if (props.selectMode) {
    emit("toggleFile", file);
    return;
  }
  emit("open", file);
}

const onCellClick: VxeTableEvents.CellClick<AlbumFileGridItem> = ({ row, column }) => {
  // checkbox 列由表格自己切勾选，避免和 cell-click 连点两次
  if (column.type === "checkbox") return;
  if (row.kind === "folder") {
    onFolderClick(row.folder);
    return;
  }
  onFileClick(row.file);
};

/** 当前行是否已勾（文件夹看全选） */
function isGridItemSelected(item: AlbumFileGridItem): boolean {
  if (item.kind === "folder") return props.isFolderSelected(item.folder.relPath);
  return props.isSelected(item.file.path);
}

/** 表格 checkbox 展示配置；勾选真相仍在父页意图模型 */
const fileCheckboxConfig = { highlight: true };

/** 把父页勾选同步到 vxe checkbox；程序写入期间忽略 checkbox 事件 */
let syncingCheckbox = false;

/**
 * 按父页选中态重写表格勾选
 * @note 框选/点行也会改父页，必须回写避免 checkbox 与行高亮各走一套
 */
async function syncFileCheckboxRows() {
  const table = tableRef.value;
  if (!table || !props.selectMode) return;
  syncingCheckbox = true;
  try {
    await table.clearCheckboxRow();
    const keys = gridItems.value.filter(isGridItemSelected).map(item => item.key);
    if (keys.length > 0) await table.setCheckboxRowKey(keys, true);
  } finally {
    syncingCheckbox = false;
  }
}

watch(
  () => [props.selectMode, gridItems.value, props.folders, props.files] as const,
  () => {
    void nextTick(() => syncFileCheckboxRows());
  }
);

watch(
  () => gridItems.value.map(item => (isGridItemSelected(item) ? item.key : "")).join("|"),
  () => {
    void nextTick(() => syncFileCheckboxRows());
  }
);

/** 行 checkbox：与点行同一套 toggle，避免连点两次 */
const onCheckboxChange: VxeTableEvents.CheckboxChange<AlbumFileGridItem> = ({ row, checked }) => {
  if (syncingCheckbox || !props.selectMode) return;
  if (isGridItemSelected(row) === checked) return;
  if (row.kind === "folder") emit("toggleFolder", row.folder.relPath);
  else emit("toggleFile", row.file);
};

/** 表头全选当前层；取消则清空本层勾选 */
const onCheckboxAll: VxeTableEvents.CheckboxAll<AlbumFileGridItem> = ({ checked }) => {
  if (syncingCheckbox || !props.selectMode) return;
  emit("checkAll", checked);
};

/**
 * 右键文件行：打开「在资源管理器中显示」
 * @note vxe 的 cell-menu 仅在启用 menu-config 时派发，这里直接吃原生 contextmenu
 */
function onBrowserContextMenu(event: MouseEvent) {
  event.preventDefault();
  const rowEl = (event.target as Element | null)?.closest?.(".vxe-body--row");
  const rowid = rowEl?.getAttribute("rowid")?.trim();
  const row = rowid ? gridItems.value.find(item => item.key === rowid) : undefined;
  if (!row || row.kind !== "file") {
    fileMenuOpen.value = false;
    return;
  }
  fileMenuTarget.value = row.file;
  fileMenuAnchorStyle.value = {
    left: `${event.clientX}px`,
    top: `${event.clientY}px`
  };
  fileMenuOpen.value = true;
}

function onFileMenuOpenChange(open: boolean) {
  fileMenuOpen.value = open;
  if (!open) fileMenuTarget.value = null;
}

function onRevealFromMenu() {
  const file = fileMenuTarget.value;
  fileMenuOpen.value = false;
  fileMenuTarget.value = null;
  if (file) emit("reveal", file);
}

function onBrowserPointerDown(event: PointerEvent) {
  if (!props.selectMode) return;
  const body = queryVxeTableBodyWrapper(wrapEl.value);
  if (!body) return;
  // 表头不参与框选；表体滚动容器同时作为 frame（选框相对视口）
  if (!body.contains(event.target as Node)) return;
  emit("pointerDown", event, { scrollEl: body, canvasEl: body });
}

function rowClassName({ row }: { row: AlbumFileGridItem }): string {
  if (!props.selectMode) return "";
  if (row.kind === "folder") return props.isFolderSelected(row.folder.relPath) ? "is-file-selected" : "";
  return props.isSelected(row.file.path) ? "is-file-selected" : "";
}

function kindLabel(kind: MediaFile["kind"]): string {
  if (kind === "video") return "视频";
  if (kind === "livephoto") return "实况";
  return "图片";
}

function formatCaptureAt(raw: string | undefined): string {
  const s = (raw ?? "").trim();
  if (!s) return "—";
  const d = dayjs(s);
  return d.isValid() ? d.format("YYYY-MM-DD HH:mm") : s;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

function formatResolution(file: MediaFile): string {
  if (file.width && file.height) return `${file.width}×${file.height}`;
  return "—";
}
</script>

<template>
  <div
    ref="wrapEl"
    class="file-browser-shell"
    :class="{ 'is-marquee': marqueeActive }"
    @pointerdown="onBrowserPointerDown"
    @contextmenu="onBrowserContextMenu"
    @dragstart="emit('dragStart', $event)"
  >
    <vxe-table
      ref="tableRef"
      class="file-vxe-table"
      height="100%"
      :data="gridItems"
      :row-config="{ keyField: 'key', isHover: true, height: FILE_LIST_ROW_H }"
      :cell-config="{ height: FILE_LIST_ROW_H }"
      :row-class-name="rowClassName"
      :virtual-y-config="{ enabled: true, gt: 60 }"
      :checkbox-config="fileCheckboxConfig"
      empty-text="此文件夹为空"
      @cell-click="onCellClick"
      @checkbox-change="onCheckboxChange"
      @checkbox-all="onCheckboxAll"
    >
      <vxe-column v-if="selectMode" type="checkbox" width="48" align="center" header-align="center" />
      <vxe-column field="thumb" title="" width="56" align="center" header-align="center">
        <template #default="{ row }">
          <span v-if="row.kind === 'folder'" class="folder-glyph-host">
            <AlbumFolderGlyph :cover-src="coverUrls.get(row.folder.relPath)" />
          </span>
          <span v-else class="thumb-host">
            <AlbumThumbMedia :file="row.file" size="sm" />
          </span>
        </template>
      </vxe-column>
      <vxe-column field="name" title="名称" min-width="140">
        <template #default="{ row }">
          {{ row.kind === "folder" ? row.folder.name : row.file.name }}
        </template>
      </vxe-column>
      <vxe-column field="kind" title="类型" width="72">
        <template #default="{ row }">
          {{ row.kind === "folder" ? "文件夹" : kindLabel(row.file.kind) }}
        </template>
      </vxe-column>
      <vxe-column field="captureAt" title="拍摄时间" width="144">
        <template #default="{ row }">
          {{ row.kind === "folder" ? "—" : formatCaptureAt(row.file.captureAt) }}
        </template>
      </vxe-column>
      <vxe-column field="size" title="大小" width="88">
        <template #default="{ row }">
          {{ row.kind === "folder" ? "—" : formatSize(row.file.size) }}
        </template>
      </vxe-column>
      <vxe-column field="resolution" title="尺寸" width="104">
        <template #default="{ row }">
          {{ row.kind === "folder" ? "—" : formatResolution(row.file) }}
        </template>
      </vxe-column>
      <template #empty>
        <a-empty description="此文件夹为空" class="state-empty-inline" />
      </template>
    </vxe-table>
    <div v-if="marqueeOverlayStyle" class="file-marquee" :style="marqueeOverlayStyle" />
    <a-dropdown :open="fileMenuOpen" :trigger="['click']" @open-change="onFileMenuOpenChange">
      <span class="file-ctx-anchor" :style="fileMenuAnchorStyle" />
      <template #overlay>
        <a-menu>
          <a-menu-item key="reveal-explorer" @click="onRevealFromMenu">在文件资源管理器中显示</a-menu-item>
        </a-menu>
      </template>
    </a-dropdown>
  </div>
</template>

<style scoped lang="scss">
.file-browser-shell {
  position: relative;
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  user-select: none;

  &.is-marquee {
    cursor: crosshair;
  }
}

.file-vxe-table {
  flex: 1;
  min-height: 0;
}

.state-empty-inline {
  padding: 48px 0;
}

.thumb-host,
.folder-glyph-host {
  display: inline-flex;
  width: v-bind("`${FILE_LIST_THUMB}px`");
  height: v-bind("`${FILE_LIST_THUMB}px`");
  border-radius: 4px;
  overflow: hidden;
  flex-shrink: 0;
  align-items: center;
  justify-content: center;
}

.folder-glyph-host {
  :deep(.folder-glyph) {
    width: 100%;
    max-height: 100%;
  }
}

.file-marquee {
  position: absolute;
  z-index: 4;
  box-sizing: border-box;
  border: 1px solid var(--color-primary);
  background: color-mix(in srgb, var(--color-primary) 18%, transparent);
  pointer-events: none;
}

.file-ctx-anchor {
  position: fixed;
  width: 0;
  height: 0;
  pointer-events: none;
}

:deep(.vxe-body--row) {
  cursor: pointer;
}

:deep(.vxe-body--row.is-file-selected) {
  background: color-mix(in srgb, var(--color-primary) 12%, transparent);
}
</style>
