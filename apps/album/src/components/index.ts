import type { App } from "vue";

import { registerCcComponents } from "./registerCcComponents";

/**
 * 全局注册：Cc 业务组件
 * Cc 组件见 registerCcComponents.ts；antd / VueUse 仍由 unplugin 按需解析
 */
export function registerGlobComp(app: App) {
  registerCcComponents(app);
}
