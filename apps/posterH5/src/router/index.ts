/**
 * 海报 H5 路由：hash 模式便于静态部署与微信内打开
 * 未登录跳转 login；登录页已登录则去 home
 */
import { createRouter, createWebHashHistory } from "vue-router"
import { useAuthStore } from "@/stores/auth"

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: "/",
      redirect: "/home"
    },
    {
      path: "/login",
      name: "login",
      component: () => import("@/views/login/index.vue"),
      meta: { title: "登录", public: true }
    },
    {
      path: "/home",
      name: "home",
      component: () => import("@/views/home/index.vue"),
      meta: { title: "我的设计" }
    },
    {
      path: "/editor",
      name: "editor",
      component: () => import("@/views/editor/index.vue"),
      meta: { title: "海报轻改" }
    }
  ]
})

router.beforeEach(to => {
  const auth = useAuthStore()
  const isPublic = Boolean(to.meta.public)
  if (!isPublic && !auth.isLoggedIn()) {
    return {
      name: "login",
      query: { redirect: to.fullPath }
    }
  }
  if (to.name === "login" && auth.isLoggedIn()) {
    return { name: "home" }
  }
  return true
})

router.afterEach(to => {
  const title = typeof to.meta.title === "string" ? to.meta.title : "海报轻改"
  document.title = title
})

export default router
