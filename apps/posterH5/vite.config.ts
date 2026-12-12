import { fileURLToPath, URL } from "node:url"
import { defineConfig, loadEnv } from "vite"
import vue from "@vitejs/plugin-vue"
import UnoCSS from "unocss/vite"
import Components from "unplugin-vue-components/vite"
import { VantResolver } from "unplugin-vue-components/resolvers"

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), "")
  const proxyTarget = env.VITE_PROXY_TARGET || "http://localhost:6060"
  return {
    base: "./",
    plugins: [
      vue(),
      UnoCSS(),
      Components({
        resolvers: [VantResolver()]
      })
    ],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url))
      }
    },
    // onnxruntime-web 含 wasm，避免预构建拆坏
    optimizeDeps: {
      exclude: ["onnxruntime-web"]
    },
    server: {
      port: 5175,
      host: true,
      proxy: {
        // 与 admin 一致：浏览器请求 /api/* → 后端去掉 /api 前缀
        "/api": {
          target: proxyTarget,
          changeOrigin: true,
          rewrite: path => path.replace(/^\/api/, "")
        }
      }
    }
  }
})
