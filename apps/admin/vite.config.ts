import { type UserConfigExport, type ConfigEnv, loadEnv } from "vite";
import { resolve } from "path";
import { createVitePlugins } from "./build/vite";
import { wrapperEnv } from "./build/utils";
import { createProxy } from "./build/vite/proxy";
import { optimizeDepsExclude, optimizeDepsInclude } from "./build/vite/optimize";

const pathResolve = (dir: string) => {
  return resolve(process.cwd(), ".", dir);
};

// https://vitejs.dev/config/
export default ({ command, mode }: ConfigEnv): UserConfigExport => {
  const isBuild = command === "build";
  const isProduction = mode === "production";
  const root = process.cwd();
  const env = loadEnv(mode, root);
  const viteEnv = wrapperEnv(env);

  return {
    root,
    base: viteEnv.VITE_PUBLIC_PATH,
    resolve: {
      alias: [
        // @/xxxx => src/xxxx
        {
          find: /@\//,
          replacement: pathResolve("src") + "/"
        },
        // /#/xxxx => types/xxxx
        {
          find: /#\//,
          replacement: pathResolve("types") + "/"
        }
      ]
    },
    // 确保 .wasm 按静态资源处理（不被当 JS 解析）
    assetsInclude: ["**/*.wasm"],
    css: {
      preprocessorOptions: {
        scss: {
          // 必须用文件系统绝对路径：@/ 别名在 Linux CI 上会被 Sass 当成相对路径再拼到当前 scss 目录，导致 ENOENT
          additionalData: `@use "${pathResolve("src/assets/style/theme.scss").replace(/\\/g, "/")}" as *;`
        }
      }
    },
    clearScreen: false,
    /*  https://cn.vitejs.dev/config/server-options.html#server-proxy */
    server: {
      host: true,
      hmr: true,
      port: viteEnv.VITE_PORT,
      strictPort: true,
      proxy: createProxy(viteEnv.VITE_PROXY)
    },
    plugins: createVitePlugins(viteEnv, isBuild),
    build: {
      minify: "terser",
      // 避免把 10MB+ wasm 内联成 base64；同内容由 content hash 自然去重
      assetsInlineLimit: 0,
      terserOptions: {
        compress: {
          //生产环境时移除console
          drop_console: isProduction,
          drop_debugger: isProduction
        }
      }
    },
    // 预构建配置
    optimizeDeps: {
      include: optimizeDepsInclude,
      exclude: ["@iconify/json", ...optimizeDepsExclude]
    }
  };
};
