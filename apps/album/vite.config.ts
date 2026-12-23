import { type Plugin, type UserConfigExport, type ConfigEnv, loadEnv } from "vite";
import { resolve } from "path";
import { createVitePlugins } from "./build/vite";
import { wrapperEnv } from "./build/utils";
import { createProxy } from "./build/vite/proxy";
import { createCsDevLogger } from "./build/vite/csDevLogger";
import { optimizeDepsExclude, optimizeDepsInclude } from "./build/vite/optimize";

const pathResolve = (dir: string) => {
  return resolve(process.cwd(), ".", dir);
};

/**
 * ORT wasm 按需远程加载（albumOrtEnv 已显式指定 wasmPaths），但 ort.bundle.min.mjs 内
 * `new URL("ort-wasm-simd-threaded.jsep.wasm", import.meta.url)` 会被 vite 当静态资源打进 dist（23.9MB 死重）。
 * 这里把它替换为纯字符串，阻止打包；运行时该默认值已被 wasmPaths 覆盖，不会用到。
 */
function stripOrtJsepAssetUrl(): Plugin {
  // 连同后面的 .href 一起替换，避免留下 "...wasm".href（字符串没有 href，值为 undefined）
  const JSEP_URL =
    /new URL\(\s*["']ort-wasm-simd-threaded\.jsep\.wasm["']\s*,\s*import\.meta\.url\s*\)(\.href)?/g;
  return {
    name: "strip-ort-jsep-asset-url",
    enforce: "pre",
    transform(code, id) {
      if (id.includes("onnxruntime-web") && id.endsWith(".mjs") && JSEP_URL.test(code)) {
        JSEP_URL.lastIndex = 0;
        return code.replace(JSEP_URL, '"ort-wasm-simd-threaded.jsep.wasm"');
      }
      return null;
    }
  };
}

// https://vitejs.dev/config/
export default ({ command, mode }: ConfigEnv): UserConfigExport => {
  const lifecycle = process.env.npm_lifecycle_event ?? "";
  // isTauri: Tauri CLI 注入 TAURI_ENV_*，或 cs:* npm 脚本（压缩关闭等）
  const isTauri =
    Boolean(process.env.TAURI_ENV_PLATFORM) || lifecycle.startsWith("cs");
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
    ...(isTauri && !isBuild ? { customLogger: createCsDevLogger() } : {}),
    // worker 子构建（new Worker(new URL(...))）不执行 plugins 里的用户 transform，
    // 必须通过 worker.plugins 注入才能改写 ORT 内的 jsep wasm URL
    worker: {
      plugins: () => [stripOrtJsepAssetUrl()]
    },
    /*  https://cn.vitejs.dev/config/server-options.html#server-proxy */
    server: {
      host: true,
      hmr: true,
      port: viteEnv.VITE_PORT,
      strictPort: true,
      proxy: createProxy(viteEnv.VITE_PROXY),
      watch: {
        // 忽略 Rust 侧变更，避免 Vite 重启与 cargo 争抢
        ignored: ["**/src-tauri/**"]
      },
      // S3 定稿：dev 同步 COOP/COEP credentialless（Tauri headers 不覆盖 Vite devUrl）
      ...(isTauri
        ? {
            headers: {
              "Cross-Origin-Opener-Policy": "same-origin",
              "Cross-Origin-Embedder-Policy": "credentialless"
            }
          }
        : {})
    },
    envPrefix: ["VITE_", "TAURI_ENV_*"],
    plugins: [
      stripOrtJsepAssetUrl(),
      ...createVitePlugins(
        {
          ...viteEnv,
          // CS/Tauri 直接读 dist 文件；.gz 仅给 Nginx，避免误配压缩产物进壳
          VITE_USE_COMPRESS: isTauri ? false : viteEnv.VITE_USE_COMPRESS
        },
        isBuild
      )
    ],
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
