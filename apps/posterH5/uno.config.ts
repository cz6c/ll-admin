/**
 * posterH5 UnoCSS
 * 对齐 uni：Iconify carbon 图标；H5 用 Wind3（非 presetUni）
 */
import {
  defineConfig,
  presetIcons,
  presetWind3,
  transformerDirectives,
  transformerVariantGroup
} from "unocss"

export default defineConfig({
  content: {
    pipeline: {
      include: ["./src/**/*.{vue,ts,tsx}"],
      exclude: ["node_modules", "dist"]
    }
  },
  presets: [
    presetWind3(),
    presetIcons({
      scale: 1.2,
      warn: true,
      // 与 uni 一致：走 Iconify 集合（carbon），开发/构建按需取图
      collections: {
        carbon: () => import("@iconify-json/carbon/icons.json").then(i => i.default)
      },
      extraProperties: {
        display: "inline-block",
        "vertical-align": "middle"
      }
    })
  ],
  transformers: [transformerDirectives(), transformerVariantGroup()],
  shortcuts: {
    "flex-center": "flex items-center justify-center",
    "flex-col-center": "flex flex-col items-center justify-center"
  },
  // 工具栏等动态 :class 绑定的图标须进 safelist
  safelist: [
    "i-carbon-grid",
    "i-carbon-text-font",
    "i-carbon-image",
    "i-carbon-color-palette",
    "i-carbon-paint-brush",
    "i-carbon-list-numbered",
    "i-carbon-layers",
    "i-carbon-center-circle",
    "i-carbon-crop",
    "i-carbon-arrows-horizontal",
    "i-carbon-arrow-up",
    "i-carbon-arrow-down",
    "i-carbon-arrow-left",
    "i-carbon-arrow-right",
    "i-carbon-chevron-up",
    "i-carbon-chevron-down",
    "i-carbon-close",
    "i-carbon-checkmark",
    "i-carbon-undo",
    "i-carbon-redo",
    "i-carbon-add",
    "i-carbon-copy",
    "i-carbon-eyedropper"
  ],
  theme: {
    colors: {
      primary: "var(--van-primary-color, #1989fa)",
      danger: "var(--van-danger-color, #ee0a24)"
    }
  }
})
