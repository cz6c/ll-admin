import type { Router } from "vue-router";
import nProgress from "nprogress";
import { message, notification } from "ant-design-vue";
import { productConfig } from "@/config";

/**
 * @description: 创建 通用路由守卫
 * @param {Router} router
 */
function setupCommonGuard(router: Router) {
  // 记录已经加载的页面
  const loadedPaths = new Set<string>();

  router.beforeEach(async to => {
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
      console.log("message guard error:" + error);
    }

    return true;
  });

  router.afterEach(async to => {
    nProgress.done();
    loadedPaths.add(to.path);
    return true;
  });
}

export function setupRouterGuard(router: Router) {
  setupCommonGuard(router);
}
