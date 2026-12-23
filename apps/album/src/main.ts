import { createApp } from "vue";
import App from "./App.vue";
import { setupStore } from "@/store";
import router, { setupRouter } from "@/router";
import { setupRouterGuard } from "@/router/guard";
import { registerGlobComp } from "@/components";
import { setupGlobDirectives } from "@/directives";

// css
import "normalize.css";
import "ant-design-vue/dist/reset.css";
import "nprogress/nprogress.css";
// 引入重置样式
import "@/assets/style/reset.scss";
import "@/assets/style/index.scss";

// unocss
import "virtual:uno.css";

import { addPreventDefault } from "@/utils/preventDefault";
import { setupAntdDefaults } from "@/utils/setupAntdDefaults";
import { diagError, installDiagGuards } from "@/utils/diag";

const isProd = process.env.NODE_ENV === "production";
isProd && addPreventDefault();

/** antdv 无 ConfigProvider.modal.centered，启动时改默认值 */
setupAntdDefaults();

installDiagGuards();

const app = createApp(App);

app.config.errorHandler = (err, _instance, info) => {
  diagError(`ui vue error (${info}): ${err instanceof Error ? err.message : String(err)}`);
};

// 配置store
setupStore(app);

// 配置路由
setupRouter(app);

// 配置路由守卫
setupRouterGuard(router);

// 注册全局组件
registerGlobComp(app);

// 注册全局指令
setupGlobDirectives(app);

app.mount("#app");
