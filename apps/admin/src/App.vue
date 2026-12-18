<template>
  <a-config-provider :locale="zhCN" :theme="antdTheme">
    <div class="app-root">
      <div class="app-body">
        <router-view />
      </div>
    </div>
  </a-config-provider>
</template>

<script setup lang="ts">
import { theme } from "ant-design-vue";
import zhCN from "ant-design-vue/es/locale/zh_CN";
import dayjs from "dayjs";
import "dayjs/locale/zh-cn";
import { useSettingsStore } from "@/store/modules/settings";
import { FONT_FAMILY, COLOR_PRIMARY, handleThemeStyle } from "@/utils/theme";

dayjs.locale("zh-cn");

defineOptions({
  name: "App"
});

const settingsStore = useSettingsStore();

/** 启动即按 seed 同步 light map → CSS，避免仅改设置时才写入 */
handleThemeStyle(settingsStore.theme || COLOR_PRIMARY);

/**
 * 全局浅色：只传 seed，中性/功能 map 交给 defaultAlgorithm 派生
 * （CSS 桥接默认见 theme.scss；改主色时 handleThemeStyle 同步 map）
 */
const antdTheme = computed(() => ({
  algorithm: theme.defaultAlgorithm,
  token: {
    colorPrimary: settingsStore.theme || COLOR_PRIMARY,
    colorInfo: settingsStore.theme || COLOR_PRIMARY,
    borderRadius: 8,
    fontFamily: FONT_FAMILY
  }
}));
</script>

<style scoped lang="scss">
.app-root {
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
