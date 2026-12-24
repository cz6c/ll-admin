<!--
  应用设置全局弹窗
  职责：开机自启、关闭到托盘、相册根目录、预览缓存清理、诊断包导出，以及底部软件版本
  主流程：打开 → 拉取 → 编辑 → 保存 → 关闭；诊断与预览缓存独立于保存
  根路径变更：保存前二次确认；确认后写入、关弹窗并强刷，避免旧扫描结果残留
-->
<script setup lang="ts">
import { getVersion } from "@tauri-apps/api/app";
import { open, save } from "@tauri-apps/plugin-dialog";
import { getAppSettings, saveAppSettings, type AppSettings } from "@/api/appSettings";
import { type AlbumSettings, clearAlbumPreviewCache, getAlbumPreviewCacheStats, getAlbumSettings } from "@/api/album";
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
/** 导出诊断包 / 打开日志目录进行中，避免连点 */
const diagBusy = ref(false);
/** 预览缓存占用字节；含 HEIC 预览、播放代理和 iCloud 云预览 */
const previewCacheBytes = ref(0);
/** 清理预览缓存进行中 */
const previewCacheBusy = ref(false);
/** 安装包版本，来自 Tauri getVersion */
const appVersion = ref("");

async function load() {
  if (!isTauri()) return;
  loading.value = true;
  try {
    Object.assign(form, await getAppSettings());
    await loadAlbumSettings();
    await loadPreviewCacheStats();
    await loadAppVersion();
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg);
  } finally {
    loading.value = false;
  }
}

/** 读取预览派生缓存占用，供设置页展示 */
async function loadPreviewCacheStats() {
  try {
    const stats = await getAlbumPreviewCacheStats();
    previewCacheBytes.value = stats.bytes || 0;
  } catch (e) {
    diagError("ui settings: failed to load preview cache stats: " + String(e));
    previewCacheBytes.value = 0;
  }
}

/** 读取当前安装版本；失败时留空，避免挡住设置主流程 */
async function loadAppVersion() {
  try {
    appVersion.value = (await getVersion()).trim();
  } catch (e) {
    diagError("ui settings: failed to load app version: " + String(e));
    appVersion.value = "";
  }
}

/**
 * 把字节数格式化成设置页可读占用
 * @param bytes 预览缓存合计字节
 */
function formatPreviewCacheSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(1)} GB`;
}

/**
 * 清理预览缓存目录
 * @note 清理后需刷新相册才会重新生成大图预览和视频代理
 */
async function onClearPreviewCache() {
  if (!isTauri() || previewCacheBusy.value) return;
  try {
    await $feedback.confirm("将删除本机预览用的临时文件，相册里的原照片和视频不会动。清理后请刷新相册，以便重新生成预览。", {
      title: "清理预览缓存",
      okText: "清理",
      okType: "danger"
    });
  } catch {
    return;
  }
  previewCacheBusy.value = true;
  try {
    const stats = await clearAlbumPreviewCache();
    previewCacheBytes.value = stats.bytes || 0;
    $feedback.message.success("预览缓存已清理，刷新相册后会重新生成");
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e);
    $feedback.message.error(msg || "清理预览缓存失败");
  } finally {
    previewCacheBusy.value = false;
  }
}

async function loadAlbumSettings() {
  try {
    const albumSettings = await getAlbumSettings();
    rootDir.value = albumSettings.rootDir || "";
    loadedRootDir.value = rootDir.value;
  } catch (e) {
    diagError("ui settings: failed to load album settings: " + String(e));
    if (isTauri()) {
      $feedback.message.error(e instanceof Error ? e.message : String(e));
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
    return true;
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : String(e) || "保存失败";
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
                <span class="text-12px font-400 text-[var(--color-text-tertiary)]">扫描与同步的落盘根目录</span>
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
            </a-form>
          </a-card>

          <a-card v-if="isTauri()" class="section-card" :bordered="true">
            <template #title>
              <div class="flex flex-wrap items-center justify-between gap-16px text-14px font-600">
                <span>预览缓存</span>
                <span class="text-12px font-400 text-[var(--color-text-tertiary)]">仅本机预览用，不是第二份备份</span>
              </div>
            </template>
            <p class="mt-0 mb-16px text-12px leading-normal text-[var(--color-text-tertiary)]">
              软件会在本机另外生成 HEIC 预览图和视频播放文件，方便在 Windows 上查看。 浏览尚未同步到本机的 iCloud
              照片时，也会留下预览缓存。相册文件夹里的原件不会被改写。
            </p>
            <div class="flex flex-wrap items-center gap-16px">
              <span class="text-14px">当前占用 {{ formatPreviewCacheSize(previewCacheBytes) }}</span>
              <a-button :loading="previewCacheBusy" :disabled="loading" @click="onClearPreviewCache">清理预览缓存</a-button>
            </div>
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

          <p v-if="appVersion" class="settings-version">版本 {{ appVersion }}</p>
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
.settings-version {
  margin: 0;
  text-align: center;
  font-size: 12px;
  line-height: 1.5;
  color: var(--color-text-tertiary);
}
</style>
