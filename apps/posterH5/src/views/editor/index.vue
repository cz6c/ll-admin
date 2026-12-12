<script setup lang="ts">
/**
 * 海报轻改编辑页（编排入口）
 * 职责：画布业务、擦除/提取、选中同步；UI 拆在 components/ 按底栏域查找
 * 底栏栈：主栏 ← 素材列表 ← 选中操作栏 ← 功能弹层
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { useRoute, useRouter } from "vue-router"
import { showConfirmDialog, showLoadingToast, showToast, closeToast } from "vant"
import type { fabric } from "fabric"
import { extractPosterText } from "@/api/posterEdit"
import { getPosterDesign, upsertPosterDesign } from "@/api/posterDesign"
import {
  createPosterCanvas,
  type CropFrame,
  type PosterLayerItem,
  type TextDirection,
  type TextListStyle
} from "@/composables/usePosterCanvas"
import { inpaintTextBoxes, inpaintWithHostBrushMask } from "@/utils/miganInpaint"
import { mapExtractErrorMessage } from "@/utils/ocrErrorMessage"
import type { SheetMode } from "./editorTypes"
import { useEditorFooter } from "./composables/useEditorFooter"
import EditorTopOps from "./components/EditorTopOps.vue"
import EditorStage from "./components/EditorStage.vue"
import EditorFooter from "./components/EditorFooter.vue"
import type { BgPickValue } from "./components/shared/BackgroundPicker.vue"

defineOptions({ name: "PosterEditor" })

const route = useRoute()
const router = useRouter()

const stageComp = ref<InstanceType<typeof EditorStage> | null>(null)
const footerComp = ref<InstanceType<typeof EditorFooter> | null>(null)
const bgInputRef = ref<HTMLInputElement | null>(null)
const imageInputRef = ref<HTMLInputElement | null>(null)
/** 当前设计稿 ID；新建保存后回填并替换 query */
const designId = ref<number | null>(null)
const designTitle = ref("未命名设计")

const artboardBg = ref<BgPickValue | null>(null)
const footerHeight = ref(0)
const baselineFooterHeight = ref(0)
let footerRo: ResizeObserver | null = null

const hasContent = ref(false)
const canUndo = ref(false)
const canRedo = ref(false)
const brushSize = ref(28)
const hasBrushStroke = ref(false)
const textLayers = ref<PosterLayerItem[]>([])
const imageLayers = ref<PosterLayerItem[]>([])
const draftFontSize = ref(28)
const draftColor = ref("#222222")
const draftCharSpacing = ref(0)
const draftLineHeightPct = ref(116)
const draftListStyle = ref<TextListStyle | null>(null)
const draftTextDir = ref<TextDirection>("horizontal")
const cropFrame = ref<CropFrame | null>(null)
const materialFrame = ref<CropFrame | null>(null)
const imagePickMode = ref<"add" | "replace">("add")

const poster = createPosterCanvas()

let brushCtx: CanvasRenderingContext2D | null = null
let drawing = false
let lastPt: { x: number; y: number } | null = null
/** 程序性切栈时忽略 selection 回调，避免误回主栏 */
let navLock = false

const {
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
} = useEditorFooter()

const cropping = computed(() => footerMode.value === "crop" || Boolean(cropFrame.value))

const boardLift = computed(() => Math.max(0, footerHeight.value - baselineFooterHeight.value))
const stageStyle = computed(() => ({
  "--poster-footer-baseline": `${baselineFooterHeight.value}px`
}))
const workspaceStyle = computed(() => ({
  transform: `translateY(-${boardLift.value}px)`
}))

function toast(message: string) {
  showToast({ message, duration: 2200 })
}

function todo(name: string) {
  toast(`${name}待开发`)
}

function refreshLayers() {
  textLayers.value = poster.listTextLayers()
  imageLayers.value = poster.listImageLayers()
}

function syncTextDraftFromActive() {
  const obj = poster.getActiveObject() as fabric.IText | null
  if (!obj || poster.getActiveKind() !== "text") return
  draftFontSize.value = Number(obj.fontSize) || 28
  draftColor.value = typeof obj.fill === "string" ? obj.fill : "#222222"
  draftCharSpacing.value = Number(obj.charSpacing) || 0
  draftLineHeightPct.value = Math.round((Number(obj.lineHeight) || 1.16) * 100)
  draftTextDir.value = poster.getTextDirection()
}

function refreshFlags() {
  hasContent.value = poster.hasContent()
  canUndo.value = poster.canUndo()
  canRedo.value = poster.canRedo()
  refreshLayers()
}

function closeTopSheet() {
  popSheet()
  syncTextDraftFromActive()
  refreshFlags()
}

function openSheet(mode: SheetMode) {
  if (poster.isCropping()) endCropIfNeeded()
  syncTextDraftFromActive()
  pushSheet(mode)
}

function getFooterEl() {
  return footerComp.value?.getFooterEl?.() ?? null
}

function syncFooterHeight() {
  const el = getFooterEl()
  if (!el) return
  const h = Math.ceil(el.getBoundingClientRect().height)
  if (h <= 0) return
  footerHeight.value = h
  if (footerMode.value === "main" && !sheetMode.value) {
    baselineFooterHeight.value = h
  } else if (baselineFooterHeight.value <= 0) {
    baselineFooterHeight.value = h
  }
}

function bindFooterObserver() {
  footerRo?.disconnect()
  footerRo = new ResizeObserver(() => syncFooterHeight())
  const el = getFooterEl()
  if (el) footerRo.observe(el)
  syncFooterHeight()
}

function measureAndMount() {
  const host = stageComp.value?.workspaceRef as HTMLElement | null | undefined
  const el = stageComp.value?.canvasEl as HTMLCanvasElement | null | undefined
  if (!host || !el) return
  const rect = host.getBoundingClientRect()
  const w = Math.max(280, Math.floor(rect.width))
  const h = Math.max(200, Math.floor(rect.height))
  if (!poster.canvas()) {
    poster.mount(el, w, h)
  } else {
    poster.resizeHost(w, h)
  }
  syncBrushCanvasSize(w, h)
}

function syncBrushCanvasSize(w: number, h: number) {
  const brush = stageComp.value?.brushCanvasEl as HTMLCanvasElement | null | undefined
  if (!brush) return
  if (brush.width !== w || brush.height !== h) {
    brush.width = w
    brush.height = h
    brushCtx = brush.getContext("2d", { willReadFrequently: true })
    hasBrushStroke.value = false
  } else if (!brushCtx) {
    brushCtx = brush.getContext("2d", { willReadFrequently: true })
  }
}

function endCropIfNeeded() {
  if (!poster.isCropping()) {
    cropFrame.value = null
    materialFrame.value = null
    if (footerMode.value === "crop") popFooter()
    return
  }
  poster.exitCrop()
  cropFrame.value = null
  materialFrame.value = null
  if (footerMode.value === "crop") popFooter()
  refreshFlags()
}

function finishCropKeepEdit() {
  endCropIfNeeded()
  if (poster.getActiveKind() === "image" && footerMode.value !== "imageEdit") {
    pushFooter("imageEdit")
  }
}

function onSelectionChange() {
  refreshFlags()
  if (navLock || eraseMode.value) return

  const kind = poster.getActiveKind()
  if (poster.isCropping() && kind !== "image") {
    endCropIfNeeded()
  }

  const active = poster.getActiveObject() as fabric.IText | null
  const textEditing = Boolean(active && (active as fabric.IText).isEditing)

  if (!kind && !textEditing) {
    sheetStack.value = []
    if (footerMode.value === "textEdit" || footerMode.value === "imageEdit" || footerMode.value === "crop") {
      resetToMain()
    }
    return
  }

  if (kind === "text" || textEditing) {
    syncTextDraftFromActive()
    if (footerMode.value === "textEdit" || footerMode.value === "crop") return
    if (!footerStack.value.includes("textList")) {
      footerStack.value = ["main", "textList", "textEdit"]
    } else {
      footerStack.value = [
        ...footerStack.value.filter(m => m !== "textEdit" && m !== "imageEdit" && m !== "crop"),
        "textEdit"
      ]
    }
    return
  }

  if (kind === "image") {
    if (footerMode.value === "crop" || footerMode.value === "imageEdit") return
    if (!footerStack.value.includes("imageList")) {
      footerStack.value = ["main", "imageList", "imageEdit"]
    } else {
      footerStack.value = [
        ...footerStack.value.filter(m => m !== "textEdit" && m !== "imageEdit" && m !== "crop"),
        "imageEdit"
      ]
    }
  }
}

async function onBgFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ""
  if (!file) return
  exitEraseMode()
  const keep = hasContent.value
  await poster.loadBackgroundFromFile(file, keep)
  resetToMain()
  refreshFlags()
  toast(keep ? "已换底图（保留图层）" : "已载入底图")
}

async function onImageFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ""
  if (!file) return
  const url = URL.createObjectURL(file)
  try {
    if (imagePickMode.value === "replace") {
      await poster.replaceActiveSticker(url)
      toast("已替换图片")
      if (sheetMode.value === "material") popSheet()
    } else {
      await poster.addSticker(url)
      toast("已添加图片")
      sheetStack.value = []
      footerStack.value = ["main", "imageList", "imageEdit"]
    }
    refreshFlags()
  } finally {
    URL.revokeObjectURL(url)
  }
}

function openBgPicker() {
  bgInputRef.value?.click()
}

function openImagePicker(mode: "add" | "replace") {
  imagePickMode.value = mode
  imageInputRef.value?.click()
}

function enterEraseMode() {
  if (!hasContent.value) {
    toast("请先选择海报图片")
    return
  }
  if (!poster.getSourceFile()) {
    toast("缺少源图，请重新选图后再擦除")
    return
  }
  sheetStack.value = []
  endCropIfNeeded()
  poster.discardSelection()
  footerStack.value = ["main", "erase"]
  poster.setInteractionEnabled(false)
  clearBrush()
  toast("涂抹要去掉的区域，然后点「开始擦除」")
}

function exitEraseMode() {
  if (!eraseMode.value) return
  footerStack.value = ["main"]
  drawing = false
  lastPt = null
  clearBrush()
  poster.setInteractionEnabled(true)
  refreshFlags()
}

function clearBrush() {
  const brush = stageComp.value?.brushCanvasEl as HTMLCanvasElement | null | undefined
  if (!brush || !brushCtx) return
  brushCtx.clearRect(0, 0, brush.width, brush.height)
  hasBrushStroke.value = false
}

function pointerPos(event: PointerEvent) {
  const brush = stageComp.value?.brushCanvasEl as HTMLCanvasElement | null | undefined
  if (!brush) return null
  const rect = brush.getBoundingClientRect()
  return {
    x: ((event.clientX - rect.left) / rect.width) * brush.width,
    y: ((event.clientY - rect.top) / rect.height) * brush.height
  }
}

function onBrushPointerDown(event: PointerEvent) {
  if (!eraseMode.value || !brushCtx) return
  event.preventDefault()
  const pt = pointerPos(event)
  if (!pt) return
  drawing = true
  lastPt = pt
  brushCtx.lineCap = "round"
  brushCtx.lineJoin = "round"
  brushCtx.strokeStyle = "rgba(238, 10, 36, 0.55)"
  brushCtx.fillStyle = "rgba(238, 10, 36, 0.55)"
  brushCtx.lineWidth = brushSize.value
  brushCtx.beginPath()
  brushCtx.arc(pt.x, pt.y, brushSize.value / 2, 0, Math.PI * 2)
  brushCtx.fill()
  hasBrushStroke.value = true
  ;(event.target as HTMLElement).setPointerCapture?.(event.pointerId)
}

function onBrushPointerMove(event: PointerEvent) {
  if (!drawing || !brushCtx || !lastPt) return
  event.preventDefault()
  const pt = pointerPos(event)
  if (!pt) return
  brushCtx.beginPath()
  brushCtx.moveTo(lastPt.x, lastPt.y)
  brushCtx.lineTo(pt.x, pt.y)
  brushCtx.stroke()
  lastPt = pt
  hasBrushStroke.value = true
}

function onBrushPointerUp(event: PointerEvent) {
  if (!drawing) return
  drawing = false
  lastPt = null
  try {
    ;(event.target as HTMLElement).releasePointerCapture?.(event.pointerId)
  } catch {
    // ignore
  }
}

async function applyBrushErase() {
  const source = poster.getSourceFile()
  const fit = poster.getBackgroundFit()
  const brush = stageComp.value?.brushCanvasEl as HTMLCanvasElement | null | undefined
  if (!source || !fit || !brush || !brushCtx) {
    toast("无法擦除：缺少底图信息")
    return
  }
  if (!hasBrushStroke.value) {
    toast("请先用画笔涂抹要擦除的区域")
    return
  }

  const loading = showLoadingToast({
    message: "擦除中…",
    duration: 0,
    forbidClick: true,
    overlay: true
  })
  try {
    const hostMask = brushCtx.getImageData(0, 0, brush.width, brush.height)
    const erased = await inpaintWithHostBrushMask(source, hostMask, fit, message => {
      loading.message = message
    })
    await poster.replaceBackgroundKeepingOverlays(erased.dataUrl)
    exitEraseMode()
    refreshFlags()
    loading.close()
    await nextTick()
    toast("已擦除涂抹区域")
  } catch (error: unknown) {
    loading.close()
    const raw = error instanceof Error ? error.message : String(error || "")
    toast(mapExtractErrorMessage(raw))
  }
}

async function confirmExtract() {
  const source = poster.getSourceFile()
  if (!source) {
    toast("请先选择海报图片")
    return
  }
  try {
    await showConfirmDialog({
      title: "智能提取文字",
      message: "将识别海报文字并自动擦除原字，成功后清空现有图层并替换为可编辑文字。"
    })
  } catch {
    return
  }
  exitEraseMode()

  const loading = showLoadingToast({
    message: "智能提取中…",
    duration: 0,
    forbidClick: true,
    overlay: true
  })
  try {
    loading.message = "识别文字中…"
    const result = await extractPosterText(source)
    const erased = await inpaintTextBoxes(
      source,
      result.texts.map(t => ({ x: t.x, y: t.y, width: t.width, height: t.height })),
      message => {
        loading.message = message
      }
    )
    await poster.applyExtractFullReplace(
      erased.dataUrl,
      result.texts,
      erased.width || result.width,
      erased.height || result.height
    )
    resetToMain()
    refreshFlags()
    loading.close()
    await nextTick()
    toast(`已提取 ${result.texts.length} 处文字`)
  } catch (error: unknown) {
    loading.close()
    const raw = error instanceof Error ? error.message : String(error || "")
    if (/migan_/i.test(raw)) {
      toast(mapExtractErrorMessage(raw))
    }
  }
}

function onMainTool(key: string) {
  if (key === "template") {
    todo("换模板")
    return
  }
  if (key === "text") {
    exitEraseMode()
    refreshLayers()
    footerStack.value = ["main", "textList"]
    return
  }
  if (key === "image") {
    exitEraseMode()
    refreshLayers()
    footerStack.value = ["main", "imageList"]
    return
  }
  if (key === "background") {
    exitEraseMode()
    pushSheet("background")
  }
}

function onArtboardBgPick(value: BgPickValue) {
  artboardBg.value = value
  poster.setArtboardBackground(value === "transparent" ? null : value)
  refreshFlags()
}

function closeListToMain() {
  sheetStack.value = []
  endCropIfNeeded()
  poster.discardSelection()
  resetToMain()
}

function onPickTextLayer(id: string) {
  poster.selectById(id)
  footerStack.value = ["main", "textList", "textEdit"]
  syncTextDraftFromActive()
}

function onPickImageLayer(id: string) {
  poster.selectById(id)
  footerStack.value = ["main", "imageList", "imageEdit"]
}

function onDeleteLayer(id: string, kind: "text" | "image") {
  poster.deleteById(id)
  refreshLayers()
  if (kind === "text" && !textLayers.value.length) {
    footerStack.value = ["main", "textList"]
  }
  if (kind === "image" && !imageLayers.value.length) {
    footerStack.value = ["main", "imageList"]
  }
}

function addTextLayer() {
  poster.addText("请输入文案")
  footerStack.value = ["main", "textList", "textEdit"]
  syncTextDraftFromActive()
  refreshFlags()
}

function openAddImageSheet() {
  imagePickMode.value = "add"
  openSheet("material")
}

function onCopyActive() {
  poster.duplicateActive()
  refreshFlags()
}

function onTextTool(key: string) {
  if (key === "style" || key === "color" || key === "sort" || key === "layer" || key === "nudge") {
    openSheet(key)
  }
}

function onImageTool(key: string) {
  if (key === "crop") {
    startCrop()
    return
  }
  if (key === "material") {
    imagePickMode.value = "replace"
    openSheet("material")
    return
  }
  if (key === "flip" || key === "layer" || key === "nudge") {
    openSheet(key)
  }
}

function startCrop() {
  sheetStack.value = []
  const session = poster.enterCrop()
  if (!session) {
    toast("请先选中图片")
    return
  }
  cropFrame.value = session.cropFrame
  materialFrame.value = session.materialFrame
  pushFooter("crop")
  toast("拖动图片或拖拽裁剪框四角")
}

function onCropFrameUpdate(frame: CropFrame) {
  cropFrame.value = frame
  poster.setCropFrame(frame)
}

function onLayerAction(action: "front" | "forward" | "backward" | "back") {
  if (action === "front") poster.bringToFront()
  else if (action === "forward") poster.bringForward()
  else if (action === "backward") poster.sendBackwards()
  else poster.sendToBack()
}

function onNudge(dx: number, dy: number) {
  poster.nudgeActive(dx, dy)
}

function onFlip(axis: "x" | "y") {
  poster.flipActive(axis)
}

function onSortPick(style: TextListStyle) {
  draftListStyle.value = style
  poster.applyTextListStyle(style)
}

function onFontSizeChange(v: number) {
  draftFontSize.value = v
  poster.applyTextStyle({ fontSize: v })
}

function onTextColorChange(hex: string) {
  draftColor.value = hex
  poster.applyTextStyle({ fill: hex })
}

function onTextStyleAction(action: string) {
  if (action === "bold") {
    const obj = poster.getActiveObject() as fabric.IText | null
    const cur = obj?.fontWeight
    poster.applyTextStyle({ fontWeight: cur === "bold" || cur === 700 ? "normal" : "bold" })
    return
  }
  if (action === "italic") {
    const obj = poster.getActiveObject() as fabric.IText | null
    poster.applyTextStyle({ fontStyle: obj?.fontStyle === "italic" ? "normal" : "italic" })
    return
  }
  if (action === "underline") {
    const obj = poster.getActiveObject() as fabric.IText | null
    poster.applyTextStyle({ underline: !obj?.underline })
    return
  }
  if (action === "linethrough") {
    const obj = poster.getActiveObject() as fabric.IText | null
    poster.applyTextStyle({ linethrough: !obj?.linethrough })
  }
}

function toggleTextDirection() {
  const next: TextDirection = draftTextDir.value === "horizontal" ? "vertical" : "horizontal"
  draftTextDir.value = next
  poster.setTextDirection(next)
}

watch([draftCharSpacing, draftLineHeightPct], () => {
  if (sheetMode.value !== "style") return
  poster.applyTextStyle({
    charSpacing: draftCharSpacing.value,
    lineHeight: draftLineHeightPct.value / 100
  })
})

async function onMaterialPick(src: string) {
  if (imagePickMode.value === "replace") {
    await poster.replaceActiveSticker(src)
    toast("已替换图片")
    popSheet()
  } else {
    await poster.addSticker(src)
    toast("已添加图片")
    sheetStack.value = []
    footerStack.value = ["main", "imageList", "imageEdit"]
  }
  refreshFlags()
}

function onMaterialUpload() {
  openImagePicker(imagePickMode.value)
}

function onExport() {
  if (!poster.hasContent()) {
    toast("请先选择图片")
    return
  }
  endCropIfNeeded()
  exitEraseMode()
  const dataUrl = poster.exportPngDataUrl()
  const a = document.createElement("a")
  a.href = dataUrl
  a.download = `poster-${Date.now()}.png`
  a.click()
  toast("已导出，微信内可长按图片保存")
}

async function onSaveDesign() {
  if (!poster.hasContent()) {
    toast("请先添加内容再保存")
    return
  }
  endCropIfNeeded()
  exitEraseMode()
  const canvasJson = poster.getCanvasJson()
  if (!canvasJson || canvasJson === "{}") {
    toast("画布为空")
    return
  }
  showLoadingToast({ message: "保存中…", forbidClick: true, duration: 0 })
  try {
    const saved = await upsertPosterDesign({
      designId: designId.value ?? undefined,
      title: designTitle.value || "未命名设计",
      canvasJson,
      coverData: poster.exportCoverDataUrl() || undefined
    })
    designId.value = saved.designId
    designTitle.value = saved.title
    if (String(route.query.id || "") !== String(saved.designId)) {
      await router.replace({ name: "editor", query: { id: String(saved.designId) } })
    }
    closeToast()
    toast("设计已保存")
  } catch (e) {
    closeToast()
    toast(e instanceof Error ? e.message : "保存失败")
  }
}

function goHome() {
  router.push({ name: "home" })
}

async function loadDesignIfNeeded() {
  const raw = route.query.id
  const id = Number(Array.isArray(raw) ? raw[0] : raw)
  if (!Number.isInteger(id) || id <= 0) {
    designId.value = null
    return
  }
  showLoadingToast({ message: "加载设计…", forbidClick: true, duration: 0 })
  try {
    const detail = await getPosterDesign(id)
    designId.value = detail.designId
    designTitle.value = detail.title || "未命名设计"
    await poster.loadCanvasJson(detail.canvasJson)
    refreshFlags()
    closeToast()
  } catch (e) {
    closeToast()
    toast(e instanceof Error ? e.message : "加载失败")
    designId.value = null
  }
}

function onUndo() {
  if (eraseMode.value) {
    clearBrush()
    return
  }
  sheetStack.value = []
  endCropIfNeeded()
  poster.undo()
  refreshFlags()
  onSelectionChange()
}

function onRedo() {
  if (eraseMode.value) return
  sheetStack.value = []
  endCropIfNeeded()
  poster.redo()
  refreshFlags()
  onSelectionChange()
}

watch(eraseMode, enabled => {
  if (!enabled) return
  nextTick(() => {
    const host = stageComp.value?.workspaceRef as HTMLElement | null | undefined
    if (!host) return
    const rect = host.getBoundingClientRect()
    syncBrushCanvasSize(Math.floor(rect.width), Math.floor(rect.height))
  })
})

watch([footerMode, sheetMode], async () => {
  await nextTick()
  syncFooterHeight()
})

onMounted(async () => {
  document.body.classList.add("poster-lock-scroll")
  await nextTick()
  bindFooterObserver()
  await nextTick()
  measureAndMount()
  poster.onSelectionChange(() => onSelectionChange())
  poster.onHistoryChange(() => refreshFlags())
  poster.onCropFramesChange(session => {
    cropFrame.value = session?.cropFrame ?? null
    materialFrame.value = session?.materialFrame ?? null
  })
  window.addEventListener("resize", measureAndMount)
  await loadDesignIfNeeded()
})

onBeforeUnmount(() => {
  document.body.classList.remove("poster-lock-scroll")
  window.removeEventListener("resize", measureAndMount)
  footerRo?.disconnect()
  footerRo = null
  poster.dispose()
})
</script>

<template>
  <div class="editor-page">
    <EditorTopOps
      :can-undo="canUndo"
      :can-redo="canRedo"
      :erase-mode="eraseMode"
      @home="goHome"
      @undo="onUndo"
      @redo="onRedo"
      @erase="enterEraseMode"
      @export="onExport"
      @save-design="onSaveDesign"
    />
    <EditorStage
      ref="stageComp"
      :stage-style="stageStyle"
      :workspace-style="workspaceStyle"
      :erase-mode="eraseMode"
      :crop-frame="cropFrame"
      :material-frame="materialFrame"
      @update:crop-frame="onCropFrameUpdate"
      @brush-down="onBrushPointerDown"
      @brush-move="onBrushPointerMove"
      @brush-up="onBrushPointerUp"
    />
    <EditorFooter
      ref="footerComp"
      v-model:brush-size="brushSize"
      v-model:artboard-bg="artboardBg"
      v-model:draft-font-size="draftFontSize"
      v-model:draft-char-spacing="draftCharSpacing"
      v-model:draft-line-height-pct="draftLineHeightPct"
      v-model:draft-color="draftColor"
      :erase-mode="eraseMode"
      :sheet-mode="sheetMode"
      :cropping="cropping"
      :show-main-bar="showMainBar"
      :show-text-list="showTextList"
      :show-image-list="showImageList"
      :show-text-edit="showTextEdit"
      :show-image-edit="showImageEdit"
      :has-brush-stroke="hasBrushStroke"
      :text-layers="textLayers"
      :image-layers="imageLayers"
      :draft-text-dir="draftTextDir"
      :draft-list-style="draftListStyle"
      @clear-brush="clearBrush"
      @exit-erase="exitEraseMode"
      @extract="confirmExtract"
      @apply-erase="applyBrushErase"
      @bg-pick="onArtboardBgPick"
      @bg-upload="openBgPicker"
      @sheet-close="closeTopSheet"
      @sheet-confirm="closeTopSheet"
      @style-action="onTextStyleAction"
      @toggle-dir="toggleTextDirection"
      @font-size-change="onFontSizeChange"
      @text-color="onTextColorChange"
      @sort-pick="onSortPick"
      @layer-action="onLayerAction"
      @nudge="onNudge"
      @flip="onFlip"
      @material-upload="onMaterialUpload"
      @material-pick="onMaterialPick"
      @crop-finish="finishCropKeepEdit"
      @main-tool="onMainTool"
      @list-done="closeListToMain"
      @text-add="addTextLayer"
      @text-pick="onPickTextLayer"
      @text-remove="id => onDeleteLayer(id, 'text')"
      @image-add="openAddImageSheet"
      @image-pick="onPickImageLayer"
      @image-remove="id => onDeleteLayer(id, 'image')"
      @copy="onCopyActive"
      @text-tool="onTextTool"
      @image-tool="onImageTool"
    />

    <input ref="bgInputRef" class="file-input" type="file" accept="image/*" @change="onBgFile" />
    <input ref="imageInputRef" class="file-input" type="file" accept="image/*" @change="onImageFile" />
  </div>
</template>

<style scoped lang="scss">
.editor-page {
  position: relative;
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  max-height: 100dvh;
  overflow: hidden;
}

.file-input {
  display: none;
}
</style>
