/**
 * 应用级设置 API
 * 职责：开机自启、关闭到托盘的 Tauri invoke
 * 适用：顶栏应用设置页
 */

import { invokeLogged as invoke } from "@/utils/diag";

/** 应用级本机配置 */
export interface AppSettings {
  /** 关闭窗口时隐藏到托盘 */
  minimizeToTrayOnClose: boolean;
  /** 开机自启 */
  autostart: boolean;
}

/** 读取应用设置 */
export function getAppSettings() {
  return invoke<AppSettings>("app_settings_get");
}

/** 保存应用设置并同步自启插件 */
export function saveAppSettings(settings: AppSettings) {
  return invoke<void>("app_settings_save", { settings });
}
