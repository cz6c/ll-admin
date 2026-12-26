<template>
  <a-config-provider :locale="zhCN" :theme="antdTheme">
    <div class="app-root is-cs">
      <CcToolsBar v-if="showShellChrome" />
      <CcSettingsModal v-if="showShellChrome" />
      <div class="app-body">
        <router-view />
      </div>
    </div>
  </a-config-provider>
</template>

<script setup lang="ts">
import { theme } from "ant-design-vue";
import zhCN from "ant-design-vue/es/locale/zh_CN";
import { message, notification } from "ant-design-vue";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { useCsSettingsModal } from "@/composables/useCsSettingsModal";
import { useIcloudSyncBackgroundNotify } from "@/views/album/icloudSync/useIcloudSyncBackgroundAlert";
import { useSettingsStore } from "@/store/modules/settings";
import { ensureCsWindowMinInnerSize, isCsMainWindow } from "@/utils/tauri";
import { listen } from "@tauri-apps/api/event";
import { FONT_FAMILY, COLOR_PRIMARY, handleThemeStyle, resolvePrimarySeed } from "@/utils/theme";

dayjs.locale("zh-cn");

defineOptions({
  name: "App"
});

const router = useRouter();
const route = useRoute();
const settingsStore = useSettingsStore();
const { open: openCsSettings } = useCsSettingsModal();

/** 激活页不展示顶栏/设置，避免未授权先改本机配置 */
const showShellChrome = computed(() => route.path !== "/license/activate" && route.path !== "/sync-float");

useIcloudSyncBackgroundNotify();

/** 启动即按 seed 同步 dark map → CSS，避免仅改设置时才写入 */
handleThemeStyle(resolvePrimarySeed(settingsStore.theme || COLOR_PRIMARY));

/**
 * 全局强制暗黑：只传 seed，中性/功能 map 交给 darkAlgorithm 派生
 * （CSS 桥接默认见 theme.scss；改主色时 handleThemeStyle 同步 map）
 */
const antdTheme = computed(() => ({
  algorithm: theme.darkAlgorithm,
  token: {
    colorPrimary: resolvePrimarySeed(settingsStore.theme || COLOR_PRIMARY),
    colorInfo: resolvePrimarySeed(settingsStore.theme || COLOR_PRIMARY),
    colorLink: resolvePrimarySeed(settingsStore.theme || COLOR_PRIMARY),
    borderRadius: 8,
    fontFamily: FONT_FAMILY
  }
}));

/** 托盘等壳层事件 → 主窗内路由（不新开窗口） */
function resolveAppNavigate(raw: string): string {
  switch (raw) {
    case "app-settings":
      return "__open_cs_settings__";
    case "album":
      return "/album/gallery";
    case "icloud":
      return "/album/icloud";
    default:
      return "/album/icloud";
  }
}

/**
 * CS 顶栏占位：message/notification 用 inline top，需与 --cs-shell-bar-height 对齐
 * （全屏遮罩类偏移见 antd.scss）
 */
function syncCsOverlayOffset() {
  const barH = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--cs-shell-bar-height")) || 34;
  // ant-design-vue 4.2 的 message.config.top 类型是 string；notification 仍接受 number
  message.config({ top: `${barH + 8}px` });
  notification.config({ top: barH + 24 });
}

onMounted(async () => {
  document.documentElement.classList.add("cs-shell");
  syncCsOverlayOffset();
  // 进度球共用 App 壳；主窗最小尺寸和 app:navigate 只能作用在 main，否则点浮球会把小球推进 iCloud 页
  if (!isCsMainWindow()) return;
  // 先卡客户区下限，再挂导航监听，避免启动瞬间可缩到外框 min 以下
  await ensureCsWindowMinInnerSize();
  // Tauri listen 默认 target 为 Any，emit_to("main") 仍会打到进度球，必须限定本窗
  listen<string>(
    "app:navigate",
    event => {
      const target = resolveAppNavigate(String(event.payload || "album"));
      if (target === "__open_cs_settings__") {
        openCsSettings();
        return;
      }
      router.push(target);
    },
    { target: "main" }
  );
});

onBeforeUnmount(() => {
  document.documentElement.classList.remove("cs-shell");
});
</script>

<style scoped lang="scss">
.app-root {
  display: flex;
  flex-direction: column;
  height: 100%;
}
.app-body {
  position: relative;
  flex: 1;
  min-height: 0;
  height: 100%;
  overflow: hidden;
}
</style>
