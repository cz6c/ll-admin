/**
 * 云相册备份助手静态路由
 * 职责：独立壳布局承载相册页；单页应用唯一业务路由
 * 适用：相册独立应用（iCloud 同步已合并进相册页浮动触发区）
 */

import type { AppRouteRecordRaw } from "#/utils";

const AlbumLayout = () => import("@/layout/album.vue");

/** 本地相册路由 */
export const albumConstantRoutes: AppRouteRecordRaw[] = [
  {
    path: "/album",
    name: "Album",
    component: AlbumLayout,
    hidden: true,
    redirect: "/album/gallery",
    meta: {
      title: "云相册备份助手",
      breadcrumb: false
    },
    children: [
      {
        path: "/album/gallery",
        name: "AlbumGallery",
        component: () => import("@/views/album/index.vue"),
        meta: { title: "相册", requiresLicense: true, noCache: true }
      }
    ]
  }
];
