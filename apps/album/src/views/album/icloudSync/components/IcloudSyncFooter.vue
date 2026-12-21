<!--
  iCloud 抽屉底栏
  职责：聚合批量下载 job 与删云 runner；下载结束提供回图库与失败重试
  适用：icloudSync/index.vue
-->
<script setup lang="ts">
import CloudSyncDrawerFooter from "../../cloudSync/components/CloudSyncDrawerFooter.vue";
import { useIcloudCloudDeleteRunner } from "../../cloudSync/useCloudSyncDeleteRunner";
import { useIcloudSyncJob } from "../useIcloudSyncJob";

defineOptions({ name: "AlbumIcloudSyncFooter" });

const props = defineProps<{
  /** 本页任务会话内展示底栏；关抽屉不清；用户 × 或登出可收起 */
  sessionActive: boolean;
}>();

const emit = defineEmits<{
  dismiss: [];
  /** 下载结束后回到本地图库 */
  viewGallery: [];
  /** 按上次入队 id 重试尚未下载成功的项 */
  retryFailed: [];
}>();

const deleteRunner = useIcloudCloudDeleteRunner();
const {
  starting,
  isCataloging,
  isCatalogTask,
  isSyncTask,
  hasActiveJob,
  isDone,
  isFailed,
  jobAccountMismatch,
  progress,
  progressPercent,
  showProgressBar,
  statusHeadline,
  statusDescription
} = useIcloudSyncJob();

const showDownloadFooter = computed(() => {
  if (!props.sessionActive) return false;
  if (isCataloging.value || isCatalogTask.value) return false;
  if (!isSyncTask.value) return false;
  if (jobAccountMismatch.value) return true;
  if (starting.value) return true;
  if (!hasActiveJob.value) return false;
  return true;
});

const visible = computed(() => {
  if (!props.sessionActive) return false;
  if (deleteRunner.showFooter.value) return true;
  return showDownloadFooter.value;
});

const progressStatsText = computed(() => {
  if (deleteRunner.showFooter.value) return "";
  const p = progress.value;
  if (p.total <= 0) return "";
  return `已下载 ${p.done} · 待下载 ${p.pending} · 失败 ${p.failed}`;
});

const footerHeadline = computed(() => (deleteRunner.showFooter.value ? deleteRunner.statusHeadline.value : statusHeadline.value));
const footerDescription = computed(() => (deleteRunner.showFooter.value ? deleteRunner.statusDescription.value : statusDescription.value));
const footerPercent = computed(() => (deleteRunner.showFooter.value ? deleteRunner.percent.value : progressPercent.value));
const footerShowBar = computed(() => {
  if (deleteRunner.showFooter.value) return deleteRunner.phase.value === "running";
  if (isDone.value && progress.value.total > 0) return true;
  return showProgressBar.value;
});
const footerShowPercent = computed(
  () => footerShowBar.value && (deleteRunner.showFooter.value ? deleteRunner.progress.value.total > 0 : progress.value.total > 0)
);
const footerFailed = computed(() => (deleteRunner.showFooter.value ? deleteRunner.isFailedFooter.value : isFailed.value && !isDone.value));

/** 进行中隐藏关闭；结束态可收起底栏 */
const footerDismissible = computed(() => {
  if (!visible.value) return false;
  if (deleteRunner.showFooter.value) return deleteRunner.phase.value === "done";
  if (isCataloging.value || isCatalogTask.value) return false;
  return isDone.value || isFailed.value || jobAccountMismatch.value;
});

/** 下载任务结束才给回看 / 重试；删云走原底栏 */
const showDownloadDoneActions = computed(() => visible.value && !deleteRunner.showFooter.value && isSyncTask.value && (isDone.value || isFailed.value));

/** 成功落盘张数；done 含失败计数时扣掉失败项 */
const savedCount = computed(() => Math.max(0, progress.value.done - progress.value.failed));

const canRetryFailed = computed(() => showDownloadDoneActions.value && (progress.value.failed > 0 || isFailed.value));
</script>

<template>
  <div v-if="visible" class="icloud-footer-stack">
    <CloudSyncDrawerFooter
      :visible="visible"
      :status-headline="footerHeadline"
      :status-description="footerDescription"
      :percent="footerPercent"
      :show-progress-bar="footerShowBar"
      :show-percent="footerShowPercent"
      :progress-stats-text="progressStatsText"
      :is-failed="footerFailed"
      :show-dismiss="footerDismissible"
      @dismiss="emit('dismiss')"
    />
    <div v-if="showDownloadDoneActions" class="icloud-footer-actions">
      <p class="icloud-footer-saved">已保存 {{ savedCount }} 张</p>
      <a-button type="primary" @click="emit('viewGallery')">去图库查看</a-button>
      <a-button v-if="canRetryFailed" @click="emit('retryFailed')">重试失败项</a-button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.icloud-footer-stack {
  display: flex;
  flex-direction: column;
  gap: 8px;
  flex-shrink: 0;
}

.icloud-footer-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.icloud-footer-saved {
  margin: 0 8px 0 0;
  font-size: 14px;
  color: var(--color-text-secondary);
}
</style>
