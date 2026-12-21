import { defineStore } from "pinia";
import { COLOR_PRIMARY, handleThemeStyle, resolvePrimarySeed, toggleClass } from "@/utils/theme";
import { WebStorage } from "@/utils/storage";

const layoutSetting = new WebStorage("localStorage").getItem("layout-setting") || {};

export const useSettingsStore = defineStore("settings", {
  state: () => ({
    // 默认主色为近黑底上的克制蓝；缓存里若仍是旧 seed，启动时升级
    theme: resolvePrimarySeed(layoutSetting.theme === undefined ? COLOR_PRIMARY : String(layoutSetting.theme)),
    greyVal: layoutSetting.greyVal === undefined ? false : layoutSetting.greyVal, // 灰色模式
    weakVal: layoutSetting.weakVal === undefined ? false : layoutSetting.weakVal, // 色弱模式
    tagsView: layoutSetting.tagsView === undefined ? true : layoutSetting.tagsView, // 是否显示 tagsView
    sidebarLogo: layoutSetting.sidebarLogo === undefined ? true : layoutSetting.sidebarLogo // 是否显示logo
  }),
  actions: {
    // 修改布局设置
    changeSetting(data: { key: string; value: string | boolean }) {
      const { key, value } = data;
      if (this.hasOwnProperty(key)) {
        this[key] = value;
        switch (key) {
          case "theme":
            // 设置主题色
            handleThemeStyle(String(value));
            break;
          case "greyVal":
            // 设置灰色模式
            toggleClass(value as boolean, "html-grey", document.querySelector("html"));
            break;
          case "weakVal":
            // 设置色弱模式
            toggleClass(value as boolean, "html-weakness", document.querySelector("html"));
            break;
        }
      }
    }
  }
});
