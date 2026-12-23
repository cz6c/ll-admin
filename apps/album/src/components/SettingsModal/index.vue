<!--
  应用设置全局弹窗
  职责：开机自启、关闭到托盘、相册根目录、备份源落盘路径，以及诊断包导出
  主流程：打开 → 拉取 → 编辑 → 保存 → 关闭；诊断区独立于保存
  根路径变更：保存前二次确认；确认后写入、关弹窗并强刷，避免旧扫描结果残留
-->
<script setup lang="ts">
import { open, save } from "@tauri-apps/plugin-dialog";
import { getAppSettings, saveAppSettings, type AppSettings } from "@/api/appSettings";
import { type AlbumSettings, getAlbumSettings } from "@/api/album";
import { formatIcloudSyncError, getIcloudSyncSettings, saveIcloudSyncSettings } from "@/api/icloudSync";
import { exportDiagPackage, openDiagLogDir } from "@/api/diag";
import { useCsSettingsModal } from "@/composables/useCsSettingsModal";
import { isTauri } from "@/utils/tauri";
import { diagError, invokeLogged as invoke } from "@/utils/diag";
import $feedback from "@/utils/feedback";
import dayjs from "dayjs";

defineOptions({ name: "SettingsModal" });

const { visible, close, notifySaved } = useCsSettingsModal();

const loading = ref(false);
const saving = ref(false);

const form = reactive<AppSettings>({
  minimizeToTrayOnClose: true,
  autostart: false
});

const rootDir = ref("");
/** 打开弹窗时的根路径，保存时用来判断是否改过相册根 */
const loadedRootDir = ref("");
/** iCloud 是否合并同步 Hidden 相册（sidecar 双枚举、Rust 单 diff） */
const syncHiddenAlbum = ref(false);
/** iCloud 是否合并同步 Shared Photo Library */
const syncSharedLibrary = ref(false);
/** 共享图库仅下载本人贡献（依赖 catalog 带回 contributed_by） */
const syncSharedOnlyOwnContributions = ref(false);
/** 导出诊断包 / 打开日志目录进行中，避免连点 */
const diagBusy = ref(false);
async function load() {
  if (!isTauri()) return;
  loading.value = true;
  try {
    Object.assign(form, await getAppSettings());
    await loadAlbumSettings();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg);
  } finally {
    loading.value = false;
  }
}

async function loadAlbumSettings() {
  try {
    const [albumSettings, icloudSettings] = await Promise.all([getAlbumSettings(), getIcloudSyncSettings()]);
    rootDir.value = albumSettings.rootDir || "";
    loadedRootDir.value = rootDir.value;
    syncHiddenAlbum.value = icloudSettings.syncHiddenAlbum === true;
    syncSharedLibrary.value = icloudSettings.syncSharedLibrary === true;
    syncSharedOnlyOwnContributions.value = icloudSettings.syncSharedOnlyOwnContributions === true;
  } catch (e) {
    diagError("ui settings: failed to load album settings: " + String(e));
    if (isTauri()) {
      $feedback.message.error(formatIcloudSyncError(e));
    }
  }
}

/**
 * 比较用根路径
 * @param path 用户输入或已保存路径
 * @returns 去空白、统一 `/`、去掉末尾斜杠并转小写后的串
 * @note 只用于判断是否改过根，不回写输入框
 */
function normalizeRootDir(path: string) {
  return path
    .trim()
    .replace(/[\\/]+/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** 当前编辑值相对打开弹窗时是否改过相册根 */
function isRootDirChanged() {
  return normalizeRootDir(rootDir.value) !== normalizeRootDir(loadedRootDir.value);
}

/**
 * 保存设置
 * 根路径变更时先二次确认，写入成功后关弹窗并强刷；取消确认则留在弹窗且不落盘
 */
async function onSave() {
  saving.value = true;
  try {
    // 空根先拦，避免用户确认重载后才被校验打回
    if (isTauri() && !rootDir.value.trim()) {
      $feedback.message.warning("请先选择相册根目录");
      return;
    }

    const rootChanged = isTauri() && isRootDirChanged();
    if (rootChanged) {
      try {
        await $feedback.confirm("相册根目录已更改。确认后将保存并重新加载应用，当前浏览位置会重置。", {
          title: "根目录已更改",
          okText: "保存并重新加载",
          okType: "primary"
        });
      } catch {
        return;
      }
    }

    await saveAppSettings({ ...form });

    if (isTauri()) {
      const ok = await saveAlbumSettings();
      if (!ok) return;
    }

    if (rootChanged) {
      close();
      window.location.reload();
      return;
    }

    $feedback.message.success("已保存");
    await notifySaved();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg);
  } finally {
    saving.value = false;
  }
}

/** 保存相册设置：校验 + 写入 album root；失败返回 false */
async function saveAlbumSettings(): Promise<boolean> {
  if (!rootDir.value.trim()) {
    $feedback.message.warning("请先选择相册根目录");
    return false;
  }
  try {
    const albumPayload: AlbumSettings = {
      rootDir: rootDir.value.trim()
    };
    await invoke("album_save_settings", { settings: albumPayload });
    const icloudSettings = await getIcloudSyncSettings();
    await saveIcloudSyncSettings({
      ...icloudSettings,
      syncHiddenAlbum: syncHiddenAlbum.value,
      syncSharedLibrary: syncSharedLibrary.value,
      syncSharedOnlyOwnContributions: syncSharedOnlyOwnContributions.value
    });
    return true;
  } catch (e: unknown) {
    const msg = isTauri() ? formatIcloudSyncError(e) : typeof e === "string" ? e : "保存失败";
    $feedback.message.error(msg);
    return false;
  }
}

async function browseRootDir() {
  try {
    const selected = await open({ directory: true, multiple: false, title: "选择相册根目录" });
    if (typeof selected === "string") {
      rootDir.value = selected;
    }
  } catch (e) {
    diagError("ui settings: root dir dialog failed: " + String(e));
  }
}

/**
 * 设置页导出脱敏诊断包；路径由系统保存对话框选择
 * @note 文件名时间戳用 day.js，与全仓日期约定一致
 */
async function onExportDiag() {
  if (!isTauri() || diagBusy.value) return;
  diagBusy.value = true;
  try {
    const dest = await save({
      title: "导出诊断包",
      defaultPath: `icloudsync-diag-${dayjs().format("YYYYMMDD-HHmmss")}.zip`,
      filters: [{ name: "Zip", extensions: ["zip"] }]
    });
    if (!dest) return;
    await exportDiagPackage(dest);
    $feedback.message.success("诊断包已导出");
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg || "导出诊断包失败");
  } finally {
    diagBusy.value = false;
  }
}

/** 打开本机日志目录，便于用户自行打包或核对 */
async function onOpenLogDir() {
  if (!isTauri() || diagBusy.value) return;
  diagBusy.value = true;
  try {
    await openDiagLogDir();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg || "打开日志目录失败");
  } finally {
    diagBusy.value = false;
  }
}

watch(visible, open => {
  if (open) {
    void load();
  }
});
</script>

<template>
  <CcDialog v-model:open="visible" title="应用设置" :width="800" :mask-closable="!saving" :keyboard="!saving" @cancel="close">
    <a-spin :spinning="loading">
      <div class="cs-settings-body">
        <div class="flex flex-col gap-16px">
          <a-card class="section-card" :bordered="true">
            <template #title>
              <div class="flex flex-wrap items-center justify-between gap-16px text-14px font-600">
                <span>客户端</span>
                <span class="text-12px font-400 text-[var(--color-text-tertiary)]">窗口与启动行为</span>
              </div>
            </template>
            <a-form :label-col="{ style: { width: '120px' } }">
              <a-form-item label="关闭到托盘">
                <div class="flex flex-wrap items-center gap-16px">
                  <a-switch v-model:checked="form.minimizeToTrayOnClose" />
                  <span class="text-12px leading-normal text-[var(--color-text-tertiary)]"> 开启后点关闭会隐藏到托盘，需托盘菜单「退出」才真正退出 </span>
                </div>
              </a-form-item>
              <a-form-item label="开机自启">
                <a-switch v-model:checked="form.autostart" />
              </a-form-item>
            </a-form>
          </a-card>

          <a-card class="section-card" :bordered="true">
            <template #title>
              <div class="flex flex-wrap items-center justify-between gap-16px text-14px font-600">
                <span>相册</span>
                <span class="text-12px font-400 text-[var(--color-text-tertiary)]">根目录与备份源落盘路径</span>
              </div>
            </template>
            <a-form :label-col="{ style: { width: '120px' } }">
              <a-form-item label="相册根目录" required>
                <div class="flex w-full gap-8px">
                  <a-input v-model:value="rootDir" placeholder="选择或输入相册根目录路径" spellcheck="false" :disabled="loading" />
                  <a-button :disabled="loading" @click="browseRootDir">浏览</a-button>
                </div>
                <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">从该目录开始递归扫描，按子目录分组展示媒体文件</p>
              </a-form-item>

              <template v-if="isTauri()">
                <a-divider orientation="left">iCloud 同步</a-divider>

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
                  <a-checkbox v-model:checked="syncSharedLibrary"> 一并同步 Shared Photo Library </a-checkbox>
                  <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">开启后与个人图库混排展示；关闭后不再刷新，已下载文件保留</p>
                </a-form-item>

                <a-form-item label="共享图库范围">
                  <a-checkbox v-model:checked="syncSharedOnlyOwnContributions" :disabled="!syncSharedLibrary"> 仅下载本人贡献的照片与视频 </a-checkbox>
                  <p class="mt-8px mb-0 text-12px leading-normal text-[var(--color-text-tertiary)]">他人添加的共享项将标记为「他人共享」并跳过下载</p>
                </a-form-item>
              </template>
            </a-form>
          </a-card>

          <a-card v-if="isTauri()" class="section-card" :bordered="true">
            <template #title>
              <div class="flex flex-wrap items-center justify-between gap-16px text-14px font-600">
                <span>诊断</span>
                <span class="text-12px font-400 text-[var(--color-text-tertiary)]">出问题时导出本机日志发给技术支持</span>
              </div>
            </template>
            <p class="mt-0 mb-16px text-12px leading-normal text-[var(--color-text-tertiary)]">
              诊断包包含运行日志、授权概况和 iCloud 登录诊断，不含密码、验证码、下发码和照片原文件。
            </p>
            <a-space>
              <a-button :loading="diagBusy" @click="onExportDiag">导出诊断包</a-button>
              <a-button :disabled="diagBusy" @click="onOpenLogDir">打开日志目录</a-button>
            </a-space>
          </a-card>
        </div>
      </div>
    </a-spin>

    <template #footer>
      <a-space>
        <a-button :disabled="saving" @click="close">取消</a-button>
        <a-button :disabled="saving || loading" @click="load">重新加载</a-button>
        <a-button type="primary" :loading="saving" @click="onSave">保存</a-button>
      </a-space>
    </template>
  </CcDialog>
</template>

<style scoped lang="scss">
.cs-settings-body {
  max-height: min(70vh, calc(100vh - var(--cs-shell-bar-height) - 180px));
  overflow: auto;
  padding-right: 4px;
}
.section-card {
  :deep(.ant-card-head) {
    padding: 12px 16px;
    min-height: auto;
  }
}
</style>
