/**
 * 编辑器底栏 / 弹层栈
 * 职责：footerStack / sheetStack 推弹与派生展示态；不含业务副作用
 */
import { computed, ref } from "vue"
import type { FooterMode, SheetMode } from "../editorTypes"

export function useEditorFooter() {
  const footerStack = ref<FooterMode[]>(["main"])
  const sheetStack = ref<SheetMode[]>([])

  const footerMode = computed(() => footerStack.value[footerStack.value.length - 1] || "main")
  const sheetMode = computed(() => sheetStack.value[sheetStack.value.length - 1] || null)
  const eraseMode = computed(() => footerMode.value === "erase")
  const showMainBar = computed(() => footerMode.value === "main" && !sheetMode.value)
  const showTextList = computed(() => footerMode.value === "textList" && !sheetMode.value)
  const showImageList = computed(() => footerMode.value === "imageList" && !sheetMode.value)
  const showTextEdit = computed(() => footerMode.value === "textEdit" && !sheetMode.value)
  const showImageEdit = computed(() => footerMode.value === "imageEdit" && !sheetMode.value)

  function pushFooter(mode: FooterMode) {
    const top = footerStack.value[footerStack.value.length - 1]
    if (top === mode) return
    footerStack.value = [...footerStack.value, mode]
  }

  function popFooter() {
    if (footerStack.value.length <= 1) {
      footerStack.value = ["main"]
      return
    }
    footerStack.value = footerStack.value.slice(0, -1)
  }

  function resetToMain() {
    sheetStack.value = []
    footerStack.value = ["main"]
  }

  function pushSheet(mode: SheetMode) {
    const top = sheetStack.value[sheetStack.value.length - 1]
    if (top === mode) return
    sheetStack.value = [...sheetStack.value, mode]
  }

  function popSheet() {
    if (!sheetStack.value.length) return
    sheetStack.value = sheetStack.value.slice(0, -1)
  }

  return {
    footerStack,
    sheetStack,
    footerMode,
    sheetMode,
    eraseMode,
    showMainBar,
    showTextList,
    showImageList,
    showTextEdit,
    showImageEdit,
    pushFooter,
    popFooter,
    resetToMain,
    pushSheet,
    popSheet
  }
}
