/**
 * Cc 业务组件全局注册类型（与 registerCcComponents.ts 同步）
 * unplugin 仅负责 antd / VueUse；Cc 组件类型在此维护
 */
/* eslint-disable */
// @ts-nocheck
export {};

declare module "vue" {
  export interface GlobalComponents {
    CcDialog: typeof import("../src/components/Dialog/index.vue")["default"];
    CcIconifyIcon: typeof import("../src/components/IconifyIcon/index.vue")["default"];
    CcImage: typeof import("../src/components/Image/index.vue")["default"];
    CcSettingsModal: typeof import("../src/components/SettingsModal/index.vue")["default"];
    CcToolsBar: typeof import("../src/components/ToolsBar/index.vue")["default"];
  }
}
