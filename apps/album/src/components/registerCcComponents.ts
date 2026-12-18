/**
 * Cc 业务组件全局注册
 * 职责：在 main.ts 启动时注册 `src/components` 下全部 Cc 前缀组件，避免 unplugin auto-import 偶发未注入
 * 适用：registerGlobComp；模板中统一使用 `<CcXxx>`，禁止再手写 .vue import
 */
import type { App, Component } from "vue";
import Dialog from "./Dialog/index.vue";
import IconifyIcon from "./IconifyIcon/index.vue";
import Image from "./Image/index.vue";
import SettingsModal from "./SettingsModal/index.vue";
import ToolsBar from "./ToolsBar/index.vue";

/** 注册名 → 组件；命名与历史 unplugin `prefix: Cc` + 目录名一致 */
const ccComponents: Record<string, Component> = {
  CcDialog: Dialog,
  CcIconifyIcon: IconifyIcon,
  CcImage: Image,
  CcSettingsModal: SettingsModal,
  CcToolsBar: ToolsBar
};

/**
 * 注册全部 Cc 业务组件到 Vue 应用
 * @param app createApp 实例
 */
export function registerCcComponents(app: App<Element>) {
  Object.entries(ccComponents).forEach(([name, component]) => {
    app.component(name, component);
  });
}
