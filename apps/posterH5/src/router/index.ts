/**
 * 海报 H5 路由：hash 模式便于静态部署与微信内打开
 */
import { createRouter, createWebHashHistory } from "vue-router"

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      redirect: "/editor"
    },
    {
      path: "/editor",
      name: "editor",
      component: () => import("@/views/editor/index.vue"),
      meta: { title: "海报轻改" }
    }
  ]
})

router.afterEach(to => {
  const title = typeof to.meta.title === "string" ? to.meta.title : "海报轻改"
  document.title = title
})

export default router
