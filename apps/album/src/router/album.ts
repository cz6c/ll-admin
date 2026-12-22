/**
 * 云相册备份助手静态路由
 * 职责：独立壳布局承载 iCloud 主页与本地相册
 * 适用：相册独立应用
 */

import type { AppRouteRecordRaw } from "#/utils";

const AlbumLayout = () => import("@/layout/album.vue");

/** iCloud 主页 + 本地相册 */
export const albumConstantRoutes: AppRouteRecordRaw[] = [
  {
    path: "/album",
    name: "Album",
    component: AlbumLayout,
    hidden: true,
    redirect: "/album/icloud",
    meta: {
      title: "云相册备份助手",
      breadcrumb: false
    },
    children: [
      {
        path: "/album/icloud",
        name: "AlbumIcloud",
        component: () => import("@/views/album/icloudSync/index.vue"),
        meta: { title: "iCloud 下载", requiresLicense: true }
      },
      {
        path: "/album/gallery",
        name: "AlbumGallery",
        component: () => import("@/views/album/index.vue"),
        meta: { title: "本地相册", requiresLicense: true, noCache: true }
      }
    ]
  }
];
