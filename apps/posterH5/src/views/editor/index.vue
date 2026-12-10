<script setup lang="ts">
/**
 * 海报轻改编辑页
 * 标题栏仅关闭+标题；其下顶部操作栏：撤销 / 反向撤销 + 保存
 * 智能提取在擦除态；底栏分层：主栏 ← 素材列表 ← 选中操作栏 ← 功能弹层
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { showConfirmDialog, showLoadingToast, showToast } from "vant"
import type { fabric } from "fabric"
import { extractPosterText } from "@/api/posterEdit"
import CropOverlay from "@/components/CropOverlay.vue"
import EditorSheet from "@/components/EditorSheet.vue"
import FlipActions from "@/components/FlipActions.vue"
import LayerActions from "@/components/LayerActions.vue"
import MaterialPicker from "@/components/MaterialPicker.vue"
import NudgeActions from "@/components/NudgeActions.vue"
import TextSortActions from "@/components/TextSortActions.vue"
import TextSpacingForm from "@/components/TextSpacingForm.vue"
import {
  createPosterCanvas,
  type CropFrame,
  type PosterLayerItem,
  type TextDirection,
  type TextListStyle
} from "@/composables/usePosterCanvas"
import { inpaintTextBoxes, inpaintWithHostBrushMask } from "@/utils/miganInpaint"
import { mapExtractErrorMessage } from "@/utils/ocrErrorMessage"

defineOptions({ name: "PosterEditor" })

type FooterMode = "main" | "textList" | "imageList" | "textEdit" | "imageEdit" | "erase" | "crop"
type SheetMode = "style" | "layout" | "sort" | "spacing" | "layer" | "nudge" | "flip" | "material"

const workspaceRef = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const brushCanvasEl = ref<HTMLCanvasElement | null>(null)
const bgInputRef = ref<HTMLInputElement | null>(null)
const imageInputRef = ref<HTMLInputElement | null>(null)

const hasContent = ref(false)
const canUndo = ref(false)
const canRedo = ref(false)
/** 底栏栈：顶层为当前展示；失焦时清空回 main */
const footerStack = ref<FooterMode[]>(["main"])
const sheetStack = ref<SheetMode[]>([])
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
/** add=从图片列表添加；replace=换图 */
const imagePickMode = ref<"add" | "replace">("add")

const poster = createPosterCanvas()

let brushCtx: CanvasRenderingContext2D | null = null
let drawing = false
let lastPt: { x: number; y: number } | null = null
/** 程序性切栈时忽略 selection 回调，避免误回主栏 */
let navLock = false

const footerMode = computed(() => footerStack.value[footerStack.value.length - 1] || "main")
const sheetMode = computed(() => sheetStack.value[sheetStack.value.length - 1] || null)
const eraseMode = computed(() => footerMode.value === "erase")
const showMainBar = computed(() => footerMode.value === "main" && !sheetMode.value)
const showTextList = computed(() => footerMode.value === "textList" && !sheetMode.value)
const showImageList = computed(() => footerMode.value === "imageList" && !sheetMode.value)
const showTextEdit = computed(() => footerMode.value === "textEdit" && !sheetMode.value)
const showImageEdit = computed(() => footerMode.value === "imageEdit" && !sheetMode.value)
const cropping = computed(() => footerMode.value === "crop" || Boolean(cropFrame.value))

const mainTools = [
  { key: "template", label: "换模板", icon: "apps-o" },
  { key: "text", label: "文字", icon: "font-o" },
  { key: "image", label: "图片", icon: "photo-o" },
  { key: "erase", label: "擦除", icon: "brush-o" }
]

const textTools = [
  { key: "style", label: "样式", icon: "font-o" },
  { key: "layout", label: "排版", icon: "bars" },
  { key: "sort", label: "排序", icon: "orders-o" },
  { key: "spacing", label: "间距", icon: "ellipsis" },
  { key: "layer", label: "图层", icon: "cluster-o" },
  { key: "nudge", label: "微调", icon: "aim" }
]

const imageTools = [
  { key: "material", label: "换图", icon: "photo-o" },
  { key: "crop", label: "裁剪", icon: "crop" },
  { key: "flip", label: "翻转", icon: "exchange" },
  { key: "layer", label: "图层", icon: "cluster-o" },
  { key: "nudge", label: "微调", icon: "aim" }
]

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
  syncTextDraftFromActive()
  refreshFlags()
}

function measureAndMount() {
  const host = workspaceRef.value
  const el = canvasEl.value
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
  const brush = brushCanvasEl.value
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
  // 完成后仍停在图片编辑层
  if (poster.getActiveKind() === "image" && footerMode.value !== "imageEdit") {
    pushFooter("imageEdit")
  }
}

function openSheet(mode: SheetMode) {
  if (poster.isCropping()) endCropIfNeeded()
  syncTextDraftFromActive()
  pushSheet(mode)
}

/** 关闭当前弹层，露出上一层（编辑栏或列表） */
function closeTopSheet() {
  popSheet()
}

/** 编辑栏「返回」：回到素材列表层（非失焦回主栏） */
function backFromEdit() {
  navLock = true
  if (sheetStack.value.length) {
    popSheet()
    navLock = false
    return
  }
  if (poster.isCropping()) {
    endCropIfNeeded()
    navLock = false
    return
  }
  const kind = poster.getActiveKind()
  poster.discardSelection()
  // 回到对应素材列表层
  sheetStack.value = []
  if (kind === "text") {
    footerStack.value = ["main", "textList"]
  } else if (kind === "image") {
    footerStack.value = ["main", "imageList"]
  } else if (footerMode.value === "textEdit") {
    footerStack.value = ["main", "textList"]
  } else if (footerMode.value === "imageEdit") {
    footerStack.value = ["main", "imageList"]
  } else {
    popFooter()
  }
  refreshFlags()
  navLock = false
}

function onSelectionChange() {
  refreshFlags()
  if (navLock || eraseMode.value) return

  const kind = poster.getActiveKind()

  if (poster.isCropping() && kind !== "image") {
    endCropIfNeeded()
  }

  // 文字输入中仍视为选中，避免双击进输入后底栏被清掉
  const active = poster.getActiveObject() as fabric.IText | null
  const textEditing = Boolean(active && (active as fabric.IText).isEditing)

  // 失焦：整栈回到主底栏（输入态除外）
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
  const brush = brushCanvasEl.value
  if (!brush || !brushCtx) return
  brushCtx.clearRect(0, 0, brush.width, brush.height)
  hasBrushStroke.value = false
}

function pointerPos(event: PointerEvent) {
  const brush = brushCanvasEl.value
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
  const brush = brushCanvasEl.value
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
  if (key === "erase") {
    enterEraseMode()
  }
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
  if (key === "style" || key === "layout" || key === "sort" || key === "spacing" || key === "layer" || key === "nudge") {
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

function onColorChange() {
  poster.applyTextStyle({ fill: draftColor.value })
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
    return
  }
}

/** 单个方向按钮：点击在水平/垂直间切换，不做高亮态 */
function toggleTextDirection() {
  const next: TextDirection = draftTextDir.value === "horizontal" ? "vertical" : "horizontal"
  draftTextDir.value = next
  poster.setTextDirection(next)
}

function onAlign(align: "left" | "center" | "right") {
  poster.applyTextAlign(align)
}

watch([draftCharSpacing, draftLineHeightPct], () => {
  if (sheetMode.value !== "spacing") return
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

function onSave() {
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
    const host = workspaceRef.value
    if (!host) return
    const rect = host.getBoundingClientRect()
    syncBrushCanvasSize(Math.floor(rect.width), Math.floor(rect.height))
  })
})

onMounted(async () => {
  document.body.classList.add("poster-lock-scroll")
  await nextTick()
  measureAndMount()
  poster.onSelectionChange(() => onSelectionChange())
  poster.onHistoryChange(() => refreshFlags())
  poster.onCropFramesChange(session => {
    cropFrame.value = session?.cropFrame ?? null
    materialFrame.value = session?.materialFrame ?? null
  })
  window.addEventListener("resize", measureAndMount)
})

onBeforeUnmount(() => {
  document.body.classList.remove("poster-lock-scroll")
  window.removeEventListener("resize", measureAndMount)
  poster.dispose()
})
</script>

<template>
  <div class="editor-page">
    <header class="editor-header">
      <button type="button" class="ghost" aria-label="关闭" @click="closeListToMain(); exitEraseMode()">
        <van-icon name="cross" />
      </button>
      <h1>
        {{
          eraseMode
            ? "画笔擦除"
            : cropping
              ? "裁剪图片"
              : showTextList
                ? "编辑文字"
                : showImageList
                  ? "编辑图片"
                  : "海报轻改"
        }}
      </h1>
      <span class="header-spacer" aria-hidden="true" />
    </header>

    <!-- 顶部操作栏：在标题栏下方、画布上方（非页面标题栏） -->
    <div class="top-ops">
      <div class="top-ops-left">
        <button type="button" class="hist-btn" :disabled="!canUndo" @click="onUndo">
          <van-icon name="revoke" />
          <span>撤销</span>
        </button>
        <button type="button" class="hist-btn" :disabled="!canRedo" @click="onRedo">
          <van-icon name="replay" />
          <span>反向撤销</span>
        </button>
      </div>
      <button type="button" class="save" @click="onSave">保存</button>
    </div>

    <main ref="workspaceRef" class="workspace">
      <div v-if="!hasContent" class="empty">
        <p>选择一张产品图或宣传海报</p>
        <van-button type="primary" round @click="openBgPicker">选择图片</van-button>
        <p class="hint">底栏可管理文字/图片素材；擦除内可用智能提取</p>
      </div>
      <canvas ref="canvasEl" class="fabric-canvas" />
      <CropOverlay
        :crop-frame="cropFrame"
        :material-frame="materialFrame"
        @update:crop-frame="onCropFrameUpdate"
      />
      <canvas
        v-show="eraseMode"
        ref="brushCanvasEl"
        class="brush-canvas"
        @pointerdown="onBrushPointerDown"
        @pointermove="onBrushPointerMove"
        @pointerup="onBrushPointerUp"
        @pointercancel="onBrushPointerUp"
      />
    </main>

    <footer class="editor-footer">
      <div v-if="eraseMode" class="erase-row">
        <span class="erase-label">笔刷</span>
        <van-slider v-model="brushSize" :min="8" :max="72" class="erase-slider" />
        <span class="erase-size">{{ brushSize }}</span>
        <button type="button" class="erase-link" @click="clearBrush">清空</button>
        <button type="button" class="erase-link" @click="exitEraseMode">取消</button>
        <button type="button" class="ai-btn" @click="confirmExtract">
          <van-icon name="aim" />
          <span>智能提取</span>
        </button>
        <button type="button" class="erase-apply" :disabled="!hasBrushStroke" @click="applyBrushErase">
          开始擦除
        </button>
      </div>

      <template v-else>
        <EditorSheet v-if="sheetMode" :show="true" @close="closeTopSheet" @confirm="closeTopSheet">
          <div v-if="sheetMode === 'style'" class="sheet-block">
            <div class="action-row">
              <button type="button" class="tool" @click="onTextStyleAction('bold')"><b>B</b><span>加粗</span></button>
              <button type="button" class="tool" @click="onTextStyleAction('italic')"><i>I</i><span>斜体</span></button>
              <button type="button" class="tool" @click="onTextStyleAction('underline')">
                <span class="u">U</span><span>下划线</span>
              </button>
              <button type="button" class="tool" @click="onTextStyleAction('linethrough')">
                <span class="s">T</span><span>删除线</span>
              </button>
              <button type="button" class="tool" @click="toggleTextDirection">
                <span>{{ draftTextDir === "horizontal" ? "一" : "丨" }}</span>
                <span>方向</span>
              </button>
            </div>
            <div class="slider-row">
              <span>文字大小</span>
              <van-slider :model-value="draftFontSize" :min="12" :max="96" @update:model-value="onFontSizeChange" />
              <span>{{ draftFontSize }}</span>
            </div>
            <div class="slider-row">
              <span>颜色</span>
              <input v-model="draftColor" type="color" @change="onColorChange" />
            </div>
          </div>

          <div v-else-if="sheetMode === 'layout'" class="action-row">
            <button type="button" class="tool" @click="onAlign('left')"><span>左</span><span>对齐</span></button>
            <button type="button" class="tool" @click="onAlign('center')"><span>中</span><span>对齐</span></button>
            <button type="button" class="tool" @click="onAlign('right')"><span>右</span><span>对齐</span></button>
          </div>

          <TextSortActions v-else-if="sheetMode === 'sort'" :active="draftListStyle" @pick="onSortPick" />

          <TextSpacingForm
            v-else-if="sheetMode === 'spacing'"
            v-model:char-spacing="draftCharSpacing"
            v-model:line-height-pct="draftLineHeightPct"
          />

          <LayerActions v-else-if="sheetMode === 'layer'" @action="onLayerAction" />
          <NudgeActions v-else-if="sheetMode === 'nudge'" @nudge="onNudge" />
          <FlipActions v-else-if="sheetMode === 'flip'" @flip="onFlip" />
          <MaterialPicker v-else-if="sheetMode === 'material'" @upload="onMaterialUpload" @pick="onMaterialPick" />
        </EditorSheet>

        <template v-else-if="cropping">
          <nav class="tool-bar">
            <button type="button" class="tool" @click="finishCropKeepEdit">
              <van-icon name="arrow-left" size="18" />
              <span>完成</span>
            </button>
            <span class="crop-hint">红框=素材 · 蓝框=裁剪（可拖角）</span>
          </nav>
        </template>

        <template v-else>
          <nav v-if="showMainBar" class="tool-bar">
            <button
              v-for="item in mainTools"
              :key="item.key"
              type="button"
              class="tool"
              @click="onMainTool(item.key)"
            >
              <van-icon :name="item.icon" size="20" />
              <span>{{ item.label }}</span>
            </button>
          </nav>

          <div v-else-if="showTextList" class="material-panel">
            <div class="material-head">
              <strong>编辑文字</strong>
              <button type="button" class="done" @click="closeListToMain">完成</button>
            </div>
            <div class="material-row">
              <button type="button" class="material-card add" @click="addTextLayer">
                <van-icon name="font-o" size="22" />
                <span>添加文字</span>
              </button>
              <div v-for="item in textLayers" :key="item.id" class="material-card">
                <button type="button" class="card-main" @click="onPickTextLayer(item.id)">
                  {{ item.label }}
                </button>
                <button type="button" class="card-del" aria-label="删除" @click.stop="onDeleteLayer(item.id, 'text')">
                  ×
                </button>
              </div>
            </div>
          </div>

          <div v-else-if="showImageList" class="material-panel">
            <div class="material-head">
              <strong>编辑图片</strong>
              <button type="button" class="done" @click="closeListToMain">完成</button>
            </div>
            <div class="material-row">
              <button type="button" class="material-card add" @click="openAddImageSheet">
                <van-icon name="plus" size="22" />
                <span>添加图片</span>
              </button>
              <div v-for="item in imageLayers" :key="item.id" class="material-card">
                <button type="button" class="card-main" @click="onPickImageLayer(item.id)">
                  <img v-if="item.preview" :src="item.preview" alt="" />
                  <span v-else>{{ item.label }}</span>
                </button>
                <button type="button" class="card-del" aria-label="删除" @click.stop="onDeleteLayer(item.id, 'image')">
                  ×
                </button>
              </div>
            </div>
          </div>

          <nav v-else-if="showTextEdit" class="tool-bar">
            <button type="button" class="tool" @click="backFromEdit">
              <van-icon name="arrow-left" size="18" />
              <span>返回</span>
            </button>
            <button type="button" class="tool" @click="onCopyActive">
              <van-icon name="records-o" size="18" />
              <span>复制</span>
            </button>
            <button
              v-for="item in textTools"
              :key="item.key"
              type="button"
              class="tool"
              @click="onTextTool(item.key)"
            >
              <van-icon :name="item.icon" size="18" />
              <span>{{ item.label }}</span>
            </button>
          </nav>

          <nav v-else-if="showImageEdit" class="tool-bar">
            <button type="button" class="tool" @click="backFromEdit">
              <van-icon name="arrow-left" size="18" />
              <span>返回</span>
            </button>
            <button type="button" class="tool" @click="onCopyActive">
              <van-icon name="records-o" size="18" />
              <span>复制</span>
            </button>
            <button
              v-for="item in imageTools"
              :key="item.key"
              type="button"
              class="tool"
              @click="onImageTool(item.key)"
            >
              <van-icon :name="item.icon" size="18" />
              <span>{{ item.label }}</span>
            </button>
          </nav>
        </template>
      </template>
    </footer>

    <input ref="bgInputRef" class="file-input" type="file" accept="image/*" @change="onBgFile" />
    <input ref="imageInputRef" class="file-input" type="file" accept="image/*" @change="onImageFile" />
  </div>
</template>

<style scoped lang="scss">
.editor-page {
  display: flex;
  flex-direction: column;
  width: 100%;
  height: 100%;
  max-height: 100dvh;
  overflow: hidden;
  background: #f2f3f5;
}

.editor-header {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  height: var(--poster-header-h);
  padding: 0 12px;
  background: #fff;
  border-bottom: 1px solid #ebedf0;

  h1 {
    margin: 0;
    font-size: 16px;
    font-weight: 600;
  }

  .ghost {
    border: 0;
    background: transparent;
    font-size: 15px;
  }

  /* 与左侧关闭按钮同宽，保持标题视觉居中 */
  .header-spacer {
    width: 24px;
    height: 1px;
  }
}

.top-ops {
  display: flex;
  flex-shrink: 0;
  align-items: center;
  justify-content: space-between;
  margin: 8px 12px 0;
  padding: 6px 10px;
  background: #fff;
  border: 1px solid #ebedf0;
  border-bottom: 0;
  border-radius: 8px 8px 0 0;

  .top-ops-left {
    display: flex;
    gap: 4px;
    align-items: center;
  }

  .hist-btn {
    display: inline-flex;
    gap: 2px;
    align-items: center;
    padding: 4px 6px;
    border: 0;
    background: transparent;
    color: #646566;
    font-size: 13px;
    white-space: nowrap;

    &:disabled {
      opacity: 0.35;
    }
  }

  .save {
    flex-shrink: 0;
    padding: 4px 8px;
    border: 0;
    background: transparent;
    color: #1989fa;
    font-size: 15px;
    font-weight: 600;
  }
}

.workspace {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  margin: 0 12px 8px;
  overflow: hidden;
  background: #e8e8e8;
  border: 1px solid #ebedf0;
  border-top: 0;
  border-radius: 0 0 8px 8px;
}

.fabric-canvas {
  display: block;
  width: 100%;
  height: 100%;
}

.brush-canvas {
  position: absolute;
  inset: 0;
  z-index: 4;
  width: 100%;
  height: 100%;
  touch-action: none;
  cursor: crosshair;
}

.empty {
  position: absolute;
  inset: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 12px;
  padding: 24px;
  text-align: center;
  background: #fafafa;

  .hint {
    margin: 0;
    color: #969799;
    font-size: 12px;
    line-height: 1.5;
  }
}

.editor-footer {
  flex-shrink: 0;
  background: #fff;
  border-top: 1px solid #ebedf0;
  padding-bottom: var(--poster-safe-bottom);
}

.erase-row {
  display: flex;
  gap: 6px;
  align-items: center;
  padding: 8px 10px 10px;

  button {
    display: inline-flex;
    gap: 4px;
    align-items: center;
    border: 0;
    background: transparent;
    color: #646566;
    font-size: 12px;

    &:disabled {
      opacity: 0.35;
    }
  }

  .ai-btn {
    flex-shrink: 0;
    padding: 5px 8px;
    border-radius: 14px;
    background: #e8f3ff;
    color: #1989fa;
    font-weight: 600;
    white-space: nowrap;
  }
}

.erase-row {
  .erase-label {
    flex-shrink: 0;
    color: #646566;
    font-size: 12px;
  }

  .erase-slider {
    flex: 1;
    min-width: 0;
  }

  .erase-size {
    width: 28px;
    color: #323233;
    font-size: 12px;
    text-align: right;
  }

  .erase-link {
    color: #646566;
    white-space: nowrap;
  }

  .erase-apply {
    padding: 5px 10px;
    border-radius: 14px;
    background: #ee0a24;
    color: #fff;
    font-weight: 600;
    white-space: nowrap;

    &:disabled {
      opacity: 0.4;
    }
  }
}

.tool-bar {
  display: flex;
  gap: 2px;
  width: 100%;
  overflow-x: auto;
  overflow-y: hidden;
  padding: 4px 8px 10px;
  touch-action: pan-x;
  overscroll-behavior-x: contain;
  -webkit-overflow-scrolling: touch;
  scrollbar-width: thin;

  .tool {
    display: flex;
    flex: 1 0 auto;
    flex-direction: column;
    gap: 2px;
    align-items: center;
    justify-content: center;
    min-width: 64px;
    padding: 6px 8px;
    border: 0;
    background: transparent;
    color: #323233;
    font-size: 11px;

    &.active {
      color: #1989fa;
      font-weight: 600;
    }
  }

  .crop-hint {
    display: flex;
    flex: 1;
    align-items: center;
    padding: 0 8px;
    color: #969799;
    font-size: 12px;
    white-space: nowrap;
  }
}

.material-panel {
  padding: 8px 12px 12px;
  background: #fff;
  color: #323233;

  .material-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;

    .done {
      border: 0;
      background: transparent;
      color: #1989fa;
      font-size: 14px;
      font-weight: 600;
    }
  }

  .material-row {
    display: flex;
    gap: 10px;
    overflow-x: auto;
    padding-bottom: 4px;
  }

  .material-card {
    position: relative;
    flex: 0 0 auto;
    width: 72px;
    height: 72px;
    border: 1px solid #ebedf0;
    border-radius: 8px;
    background: #f7f8fa;
    color: #323233;

    &.add {
      display: flex;
      flex-direction: column;
      gap: 4px;
      align-items: center;
      justify-content: center;
      font-size: 11px;
    }

    .card-main {
      width: 100%;
      height: 100%;
      padding: 6px;
      overflow: hidden;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: #323233;
      font-size: 12px;
      line-height: 1.3;
      text-align: left;

      img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
    }

    .card-del {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 18px;
      height: 18px;
      border: 0;
      border-radius: 50%;
      background: rgb(0 0 0 / 45%);
      color: #fff;
      font-size: 12px;
      line-height: 18px;
    }
  }
}

.sheet-block,
.action-row {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.action-row {
  flex-direction: row;
  overflow-x: auto;
}

.tool {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 2px;
  align-items: center;
  min-width: 56px;
  padding: 6px;
  border: 0;
  background: transparent;
  color: #323233;
  font-size: 11px;

  &.active {
    color: #1989fa;
    font-weight: 600;
  }

  .u {
    text-decoration: underline;
  }

  .s {
    text-decoration: line-through;
  }
}

.slider-row {
  display: flex;
  gap: 10px;
  align-items: center;
  padding: 0 6px;
  font-size: 12px;
  color: #646566;

  .van-slider {
    flex: 1;
  }
}

.file-input {
  display: none;
}
</style>
