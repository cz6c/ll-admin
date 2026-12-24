<!--
  iCloud 同步账号设置弹窗
  职责：编辑当前已登录 Apple ID 的 Hidden / 共享图库开关
  适用：同步页页头入口；未登录不打开
  主流程：打开 → 读取当前账号设置 → 保存 → 通知页面按新开关刷新目录
-->
<script setup lang="ts">
import { formatIcloudSyncError, getIcloudSyncSettings, saveIcloudSyncSettings, type IcloudSyncSettings } from "@/api/icloudSync";
import { isTauri } from "@/utils/tauri";
import $feedback from "@/utils/feedback";

defineOptions({ name: "IcloudSyncSettingsModal" });

const open = defineModel<boolean>("open", { default: false });

const emit = defineEmits<{
  /** 开关已写入；页面据此刷新目录 */
  saved: [];
}>();

const loading = ref(false);
const saving = ref(false);
/** 打开时的当前账号设置，保存时带回 appleId 等非开关字段 */
const loaded = ref<IcloudSyncSettings | null>(null);
/** iCloud 是否合并同步 Hidden 相册（sidecar 双枚举、Rust 单 diff） */
const syncHiddenAlbum = ref(false);
/** iCloud 是否合并同步 Shared Photo Library */
const syncSharedLibrary = ref(false);
/** 共享图库仅下载本人贡献（依赖 catalog 带回 contributed_by） */
const syncSharedOnlyOwnContributions = ref(false);

async function load() {
  if (!isTauri()) return;
  loading.value = true;
  try {
    const settings = await getIcloudSyncSettings();
    loaded.value = settings;
    syncHiddenAlbum.value = settings.syncHiddenAlbum === true;
    syncSharedLibrary.value = settings.syncSharedLibrary === true;
    syncSharedOnlyOwnContributions.value = settings.syncSharedOnlyOwnContributions === true;
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    loading.value = false;
  }
}

/** 把三个同步开关写回当前账号 */
async function onSave() {
  if (!loaded.value?.appleId.trim()) {
    $feedback.message.warning("请先登录 Apple ID");
    return;
  }
  saving.value = true;
  try {
    await saveIcloudSyncSettings({
      ...loaded.value,
      syncHiddenAlbum: syncHiddenAlbum.value,
      syncSharedLibrary: syncSharedLibrary.value,
      syncSharedOnlyOwnContributions: syncSharedOnlyOwnContributions.value
    });
    $feedback.message.success("已保存");
    open.value = false;
    emit("saved");
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    saving.value = false;
  }
}

watch(open, visible => {
  if (visible) {
    void load();
  }
});
</script>

<template>
  <CcDialog v-model:open="open" title="同步设置" :width="560" :mask-closable="!saving" :keyboard="!saving">
    <a-spin :spinning="loading">
      <a-form :label-col="{ style: { width: '120px' } }">
        <a-form-item label="落盘目录">
          <p class="mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">
            固定路径：相册根/iCloudSync/&lt;Apple ID&gt;/；隐藏相册在 …/Hidden/；共享图库在 …/Shared/
          </p>
        </a-form-item>
        <a-form-item label="同步隐藏相册">
          <a-checkbox v-model:checked="syncHiddenAlbum">一并同步 Hidden 相册</a-checkbox>
          <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">开启后与个人图库混排展示；关闭后不再刷新，已下载文件保留</p>
        </a-form-item>
        <a-form-item label="同步共享图库">
          <a-checkbox v-model:checked="syncSharedLibrary">一并同步 Shared Photo Library</a-checkbox>
          <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">开启后与个人图库混排展示；关闭后不再刷新，已下载文件保留</p>
        </a-form-item>
        <a-form-item label="共享图库范围">
          <a-checkbox v-model:checked="syncSharedOnlyOwnContributions" :disabled="!syncSharedLibrary">仅下载本人贡献的照片与视频</a-checkbox>
          <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">他人添加的共享项会在来源列显示「他人共享」，并跳过下载</p>
        </a-form-item>
      </a-form>
    </a-spin>
    <template #footer>
      <a-space>
        <a-button :disabled="saving" @click="open = false">取消</a-button>
        <a-button type="primary" :loading="saving" :disabled="loading" @click="onSave">保存</a-button>
      </a-space>
    </template>
  </CcDialog>
</template>
