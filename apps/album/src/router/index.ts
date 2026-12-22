import { createRouter, createWebHistory, createWebHashHistory } from "vue-router";
import type { RouteRecordRaw, RouterHistory } from "vue-router";
import type { App } from "vue";
import type { AppRouteRecordRaw } from "#/utils";
import { albumConstantRoutes } from "@/router/album";

export enum RouterEnum {
  // 相册首页 name
  BASE_HOME_NAME = "AlbumIcloud",
  // 404
  BASE_NOT_FOUND_NAME = "NOT_FOUND"
}

// 路由表（相册独立应用：激活页 + iCloud 主页 + 本地相册 + 进度球 + 兜底）
const routesList: AppRouteRecordRaw[] = [
  { path: "/", name: "Root", redirect: "/album/icloud" },
  {
    path: "/license/activate",
    name: "LicenseActivate",
    component: () => import("@/views/license/ActivatePage.vue"),
    meta: { title: "激活", noCache: true }
  },
  {
    path: "/sync-float",
    name: "SyncFloat",
    component: () => import("@/views/syncFloat/index.vue"),
    meta: { title: "同步进度", requiresLicense: true, noCache: true }
  },
  ...albumConstantRoutes,
  {
    path: "/:pathMatch(.*)*",
    name: RouterEnum.BASE_NOT_FOUND_NAME,
    redirect: "/album/icloud"
  }
];

export const constantRoutes = [...routesList] as RouteRecordRaw[];

/** 获取路由历史模式 https://next.router.vuejs.org/zh/guide/essentials/history-mode.html */
function getHistoryMode(routerHistory): RouterHistory {
  // len为1 代表只有历史模式 为2 代表历史模式中存在base参数 https://next.router.vuejs.org/zh/api/#%E5%8F%82%E6%95%B0-1
  const historyMode = routerHistory.split(",");
  const leftMode = historyMode[0];
  const rightMode = historyMode[1];
  // no param
  if (historyMode.length === 1) {
    if (leftMode === "hash") {
      return createWebHashHistory("");
    } else if (leftMode === "h5") {
      return createWebHistory("");
    }
  } //has param
  else if (historyMode.length === 2) {
    if (leftMode === "hash") {
      return createWebHashHistory(rightMode);
    } else if (leftMode === "h5") {
      return createWebHistory(rightMode);
    }
  }
}

// app router
const router = createRouter({
  history: getHistoryMode(import.meta.env.VITE_ROUTER_HISTORY),
  scrollBehavior(to, from, savedPosition) {
    if (savedPosition) {
      return savedPosition;
    } else {
      return to.hash ? { behavior: "smooth", el: to.hash } : { top: 0, left: 0 };
    }
  },
  routes: constantRoutes
});

export default router;

// 配置路由器
export function setupRouter(app: App<Element>) {
  app.use(router);
}
