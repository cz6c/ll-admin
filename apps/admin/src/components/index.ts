import type { App } from "vue";
// 图片裁剪
import VueCropper from "vue-cropper";
import "vue-cropper/dist/index.css";
// VxeTable
import { lazyVxeTable } from "./vxeTable";
import "vxe-table/styles/cssvar.scss";
import "vxe-table/lib/style.css";
import "vxe-pc-ui/styles/cssvar.scss";
import "vxe-pc-ui/lib/style.css";
/** 须在 VXE cssvar 之后：浅色色板桥接到全局 token */
import "@/assets/style/vxeThemeBridge.scss";
// vue-tippy
import VueTippy from "vue-tippy";
import "tippy.js/dist/tippy.css";
import "tippy.js/themes/light.css";

import { registerCcComponents } from "./registerCcComponents";

/**
 * 全局注册：Cc 业务组件 + 第三方插件（VXE、Tippy、Cropper）
 * Cc 组件见 registerCcComponents.ts；antd / VueUse 仍由 unplugin 按需解析
 */
export function registerGlobComp(app: App) {
  registerCcComponents(app);
  app.use(VueCropper);
  app.use(lazyVxeTable);
  app.use(VueTippy, {
    defaultProps: {
      appendTo: () => document.body,
      interactive: true,
      theme: "light",
      maxWidth: 500,
      zIndex: 9999
    }
  });
}
