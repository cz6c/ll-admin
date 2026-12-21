import type { App } from "vue";
import { registerVxeTable } from "./vxeTable";
import "vxe-table/styles/cssvar.scss";
import "vxe-table/lib/style.css";
import "vxe-pc-ui/styles/cssvar.scss";
import "vxe-pc-ui/lib/style.css";
/** 须在 VXE cssvar 之后：暗黑色板桥接到全局 token */
import "@/assets/style/vxeThemeBridge.scss";

import { registerCcComponents } from "./registerCcComponents";

/**
 * 全局注册：Cc 业务组件 + VXE 表格
 * Cc 组件见 registerCcComponents.ts；antd / VueUse 仍由 unplugin 按需解析
 */
export function registerGlobComp(app: App) {
  registerCcComponents(app);
  registerVxeTable(app);
}
