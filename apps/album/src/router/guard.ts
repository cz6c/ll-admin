import type { Router } from "vue-router";
import nProgress from "nprogress";
import { message, notification } from "ant-design-vue";
import { productConfig } from "@/config";
import { getLicenseState } from "@/api/license";
import { isCsMainWindow, isTauri } from "@/utils/tauri";
import { diagError, diagInfo } from "@/utils/diag";

const ACTIVATE_PATH = "/license/activate";
/** 进度球独立窗只渲染该路由；被主窗导航带跑后会露出被裁切的 iCloud 页 */
const SYNC_FLOAT_PATH = "/sync-float";

/**
 * @description: 创建 通用路由守卫
 * @param {Router} router
 */
function setupCommonGuard(router: Router) {
  // 记录已经加载的页面
  const loadedPaths = new Set<string>();

  router.beforeEach(async to => {
    // 附属窗不能跟主窗路由；授权失败也不能把进度球改成激活页
    if (isTauri() && !isCsMainWindow()) {
      return to.path === SYNC_FLOAT_PATH ? true : SYNC_FLOAT_PATH;
    }

    to.meta.loaded = loadedPaths.has(to.path);

    // 页面加载进度条
    if (!to.meta.loaded) {
      nProgress.start();
    }

    // 动态title
    const BASE_TITLE = productConfig.title;
    document.title = to.meta.title ? `${to.meta.title} | ${BASE_TITLE}` : `${BASE_TITLE}`;

    // 路由切换时关闭消息实例
    try {
      message.destroy();
      notification.destroy();
    } catch (error) {
      diagError("ui message guard error: " + String(error));
    }

    // 桌面端：启动校验未通过则只允许进激活页
    if (isTauri()) {
      try {
        const state = await getLicenseState();
        if (!state.activated && to.path !== ACTIVATE_PATH) {
          return ACTIVATE_PATH;
        }
        if (state.activated && to.path === ACTIVATE_PATH) {
          return "/album/icloud";
        }
      } catch (error) {
        diagError("license guard error: " + String(error));
        if (to.path !== ACTIVATE_PATH) return ACTIVATE_PATH;
      }
    }

    return true;
  });

  router.afterEach(async to => {
    nProgress.done();
    loadedPaths.add(to.path);
    diagInfo(`ui route=${to.path}`);
    return true;
  });
}

export function setupRouterGuard(router: Router) {
  setupCommonGuard(router);
}
