<!--
  本地相册列表头部 — 工具栏 + 缩略图生成进度
  职责：宫格视图的图库筛选 / 文件视图的路径面包屑、统计文字、返回 iCloud、视图切换、清理重复、刷新；缩略图生成中显示进度条
  适用：album/index.vue；宫格视图直接放在内容上方，文件视图经 AlbumFileBrowser 的 top 插槽放进 vxe-grid 顶部
-->
<script setup lang="ts">
import type { AlbumBreadcrumbCrumb, AlbumRelDir } from "../albumFileBrowser";
import type { AlbumViewMode } from "../useAlbumModeSelect";

defineOptions({ name: "AlbumListHeader" });

defineProps<{
  viewMode: AlbumViewMode;
  librarySelectOptions: { value: string; label: string }[];
  fileBreadcrumbs: AlbumBreadcrumbCrumb[];
  filteredStatsText: string;
  viewModeToggleTitle: string;
  viewModeToggleIcon: string;
  loading: boolean;
  thumbsGenerating: boolean;
  scanProgressLabel: string;
  scanProgressPercent: number;
}>();

const libraryFilter = defineModel<string | null>("libraryFilter", { default: null });

const emit = defineEmits<{
  navigate: [relPath: AlbumRelDir];
  goIcloud: [];
  toggleView: [];
  openDuplicates: [];
  refresh: [];
}>();
</script>

<template>
  <div class="album-toolbar">
    <a-select
      v-if="viewMode === 'gallery'"
      v-model:value="libraryFilter"
      class="album-library-filter"
      allow-clear
      placeholder="全部图库"
      :options="librarySelectOptions"
    />
    <nav v-else class="album-file-crumbs" aria-label="当前路径">
      <template v-for="(crumb, idx) in fileBreadcrumbs" :key="crumb.relPath">
        <span v-if="idx > 0" class="crumb-sep" aria-hidden="true">/</span>
        <button
          type="button"
          class="crumb-btn"
          :class="{ 'is-current': idx === fileBreadcrumbs.length - 1 }"
          :disabled="idx === fileBreadcrumbs.length - 1"
          @click="emit('navigate', crumb.relPath)"
        >
          {{ crumb.title }}
        </button>
      </template>
    </nav>
    <span class="album-stats" :title="filteredStatsText">{{ filteredStatsText }}</span>
    <div class="album-toolbar-actions">
      <a-button type="default" title="返回 iCloud" @click="emit('goIcloud')">
        <template #icon>
          <CcIconifyIcon icon="mdi:cloud-outline" width="16px" height="16px" />
        </template>
        返回 iCloud
      </a-button>
      <a-button shape="circle" :title="viewModeToggleTitle" @click="emit('toggleView')">
        <template #icon>
          <CcIconifyIcon :icon="viewModeToggleIcon" width="16px" height="16px" />
        </template>
      </a-button>
      <a-button shape="circle" title="清理重复下载" @click="emit('openDuplicates')">
        <template #icon>
          <CcIconifyIcon icon="ant-design:clear-outlined" width="16px" height="16px" />
        </template>
      </a-button>
      <a-button shape="circle" :loading="loading" title="刷新相册（强制重扫磁盘）" @click="emit('refresh')">
        <template #icon>
          <CcIconifyIcon icon="ant-design:reload-outlined" width="16px" height="16px" />
        </template>
      </a-button>
    </div>
  </div>

  <div v-if="thumbsGenerating" class="thumb-progress-bar">
    <span>{{ scanProgressLabel }}</span>
    <a-progress :percent="scanProgressPercent" size="small" :show-info="false" class="thumb-progress-track" />
  </div>
</template>

<style scoped lang="scss">
.album-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-bottom: 1px solid var(--border-color);
}

.album-stats {
  flex: 1;
  min-width: 120px;
  font-size: 14px;
  color: var(--color-text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.album-toolbar-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.album-library-filter {
  width: 220px;
}

.album-file-crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px;
  min-width: 0;
  max-width: min(480px, 40vw);
  font-size: 14px;
}

.crumb-sep {
  color: var(--color-text-quaternary);
  user-select: none;
}

.crumb-btn {
  margin: 0;
  padding: 0 2px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: var(--color-primary);
  cursor: pointer;
  max-width: 140px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;

  &.is-current,
  &:disabled {
    color: var(--color-text);
    cursor: default;
  }

  &:not(:disabled):hover {
    background: var(--color-fill-secondary);
  }
}

.thumb-progress-bar {
  display: flex;
  align-items: center;
  gap: 12px;
  padding: 8px 12px;
  font-size: 12px;
  color: var(--color-text-secondary);
  border-bottom: 1px solid var(--border-color);
}

.thumb-progress-track {
  flex: 1;
  max-width: 200px;
  margin: 0;
}
</style>
