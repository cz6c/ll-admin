/**
 * 海报轻改 H5 入口
 * 职责：挂载 Vue、路由、Pinia；移动端锁滚避免画布手势与页面滚动冲突
 */
import { createApp } from "vue"
import { createPinia } from "pinia"
import App from "./App.vue"
import router from "./router"
import "vant/lib/index.css"
import "virtual:uno.css"
import "./styles/index.scss"

const app = createApp(App)
app.use(createPinia())
app.use(router)
app.mount("#app")
