/**
 * 编辑器底栏 / 弹层模式与工具项类型
 * 适用：footer 栈、sheet 栈、工具栏配置
 */

export type FooterMode = "main" | "textList" | "imageList" | "textEdit" | "imageEdit" | "erase" | "crop"

export type SheetMode =
  | "style"
  | "color"
  | "sort"
  | "layer"
  | "nudge"
  | "flip"
  | "material"
  | "background"

export interface EditorToolItem {
  key: string
  label: string
  /** UnoCSS Iconify class，动态绑定须进 safelist */
  icon: string
}

/** icon 为 UnoCSS Iconify class（动态绑定须在 uno safelist） */
export const MAIN_TOOLS: EditorToolItem[] = [
  { key: "template", label: "换模板", icon: "i-carbon-grid" },
  { key: "text", label: "文字", icon: "i-carbon-text-font" },
  { key: "image", label: "图片", icon: "i-carbon-image" },
  { key: "background", label: "背景", icon: "i-carbon-color-palette" }
]

export const TEXT_TOOLS: EditorToolItem[] = [
  { key: "style", label: "样式", icon: "i-carbon-text-font" },
  { key: "color", label: "颜色", icon: "i-carbon-color-palette" },
  { key: "sort", label: "排序", icon: "i-carbon-list-numbered" },
  { key: "layer", label: "图层", icon: "i-carbon-layers" },
  { key: "nudge", label: "微调", icon: "i-carbon-center-circle" }
]

export const IMAGE_TOOLS: EditorToolItem[] = [
  { key: "material", label: "换图", icon: "i-carbon-image" },
  { key: "crop", label: "裁剪", icon: "i-carbon-crop" },
  { key: "flip", label: "翻转", icon: "i-carbon-arrows-horizontal" },
  { key: "layer", label: "图层", icon: "i-carbon-layers" },
  { key: "nudge", label: "微调", icon: "i-carbon-center-circle" }
]
