<script setup lang="ts">
/**
 * 海报轻改编辑页
 * 主流程：选图 → 画笔擦除 / 叠字贴纸 → 保存
 * 智能提取为附加：VLM 抽字 + 自动 mask 擦除后全量替换
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from "vue"
import { showConfirmDialog, showLoadingToast, showToast } from "vant"
import type { fabric } from "fabric"
import { STICKER_CATALOG } from "@/assets/stickers/catalog"
import { extractPosterText } from "@/api/posterEdit"
import { createPosterCanvas } from "@/composables/usePosterCanvas"
import { inpaintTextBoxes, inpaintWithHostBrushMask } from "@/utils/miganInpaint"
import { mapExtractErrorMessage } from "@/utils/ocrErrorMessage"

defineOptions({ name: "PosterEditor" })

const workspaceRef = ref<HTMLElement | null>(null)
const canvasEl = ref<HTMLCanvasElement | null>(null)
const brushCanvasEl = ref<HTMLCanvasElement | null>(null)
const fileInputRef = ref<HTMLInputElement | null>(null)

const hasContent = ref(false)
const hasSelection = ref(false)
const canUndo = ref(false)
const canRedo = ref(false)
const eraseMode = ref(false)
const brushSize = ref(28)
const hasBrushStroke = ref(false)
const panel = ref<"none" | "text" | "sticker">("none")
const draftText = ref("请输入文案")
const draftFontSize = ref(28)
const draftColor = ref("#222222")

const poster = createPosterCanvas()

let brushCtx: CanvasRenderingContext2D | null = null
let drawing = false
let lastPt: { x: number; y: number } | null = null

const panelModel = computed({
  get: () => panel.value !== "none",
  set: (v: boolean) => {
    if (!v) panel.value = "none"
  }
})

/** 底栏：擦除为主能力，其余为叠层工具 */
const bottomTools = [
  { key: "erase", label: "擦除", icon: "brush-o" },
  { key: "text", label: "文字", icon: "font-o" },
  { key: "sticker", label: "贴纸", icon: "photo-o" },
  { key: "layout", label: "排版", icon: "column" },
  { key: "swap", label: "换图", icon: "exchange" }
]

function toast(message: string) {
  showToast({ message, duration: 2200 })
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
    brushCtx = brush.getContext("2d")
    hasBrushStroke.value = false
  } else if (!brushCtx) {
    brushCtx = brush.getContext("2d")
  }
}

function refreshFlags() {
  hasContent.value = poster.hasContent()
  hasSelection.value = Boolean(poster.getActiveObject())
  canUndo.value = poster.canUndo()
  canRedo.value = poster.canRedo()
}

async function onPickFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ""
  if (!file) return
  exitEraseMode()
  const keep = hasContent.value
  await poster.loadBackgroundFromFile(file, keep)
  refreshFlags()
  toast(keep ? "已换底图（保留图层）" : "已载入底图")
}

function openPicker() {
  fileInputRef.value?.click()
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
  panel.value = "none"
  eraseMode.value = true
  poster.setInteractionEnabled(false)
  clearBrush()
  toast("涂抹要去掉的区域，然后点「开始擦除」")
}

function exitEraseMode() {
  if (!eraseMode.value) return
  eraseMode.value = false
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
    // fit 仅作兼容；mask 缩放按源图像素 + 宿主画布 letterbox 自行计算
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
  exitEraseMode()
  try {
    await showConfirmDialog({
      title: "智能提取文字",
      message: "将识别海报文字并自动擦除原字，成功后清空现有图层并替换为可编辑文字。"
    })
  } catch {
    return
  }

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
    refreshFlags()
    panel.value = "none"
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

function openTextPanel() {
  exitEraseMode()
  const obj = poster.getActiveObject() as { text?: string; fontSize?: number; fill?: string; type?: string } | null
  if (obj && (obj.type === "i-text" || obj.type === "text")) {
    draftText.value = obj.text || ""
    draftFontSize.value = Number(obj.fontSize) || 28
    draftColor.value = typeof obj.fill === "string" ? obj.fill : "#222222"
  } else {
    draftText.value = "请输入文案"
    draftFontSize.value = 28
    draftColor.value = "#222222"
  }
  panel.value = "text"
}

function onTool(key: string) {
  if (key === "erase") {
    if (eraseMode.value) {
      exitEraseMode()
      return
    }
    enterEraseMode()
    return
  }
  if (key === "text") {
    openTextPanel()
    return
  }
  if (key === "sticker") {
    exitEraseMode()
    panel.value = "sticker"
    return
  }
  if (key === "layout") {
    exitEraseMode()
    const obj = poster.getActiveObject() as fabric.IText | null
    if (!obj) {
      toast("请先选中对象")
      return
    }
    obj.set("textAlign", "center")
    poster.canvas()?.requestRenderAll()
    toast("已居中对齐")
    return
  }
  if (key === "swap") {
    exitEraseMode()
    openPicker()
  }
}

function applyDraftText() {
  const obj = poster.getActiveObject() as fabric.IText | null
  if (obj && (obj.type === "i-text" || obj.type === "text")) {
    obj.set({
      text: draftText.value,
      fontSize: draftFontSize.value,
      fill: draftColor.value
    })
    poster.canvas()?.requestRenderAll()
  } else {
    poster.addText(draftText.value)
    const created = poster.getActiveObject() as fabric.IText | null
    created?.set({ fontSize: draftFontSize.value, fill: draftColor.value })
    poster.canvas()?.requestRenderAll()
  }
  panel.value = "none"
  refreshFlags()
}

async function addSticker(src: string) {
  await poster.addSticker(src)
  panel.value = "none"
  refreshFlags()
}

function onSave() {
  if (!poster.hasContent()) {
    toast("请先选择图片")
    return
  }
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
  poster.undo()
  refreshFlags()
}

function onRedo() {
  if (eraseMode.value) return
  poster.redo()
  refreshFlags()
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
  poster.onSelectionChange(() => refreshFlags())
  poster.onHistoryChange(() => refreshFlags())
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
      <button type="button" class="ghost" aria-label="关闭" @click="panel = 'none'; exitEraseMode()">
        <van-icon name="cross" />
      </button>
      <h1>{{ eraseMode ? "画笔擦除" : "海报轻改" }}</h1>
      <button type="button" class="save" @click="onSave">保存</button>
    </header>

    <main ref="workspaceRef" class="workspace">
      <div v-if="!hasContent" class="empty">
        <p>选择一张产品图或宣传海报</p>
        <van-button type="primary" round @click="openPicker">选择图片</van-button>
        <p class="hint">可用「擦除」涂抹去字；「智能提取」可一键拆成可编辑文字</p>
      </div>
      <canvas ref="canvasEl" class="fabric-canvas" />
      <canvas
        v-show="eraseMode"
        ref="brushCanvasEl"
        class="brush-canvas"
        @pointerdown="onBrushPointerDown"
        @pointermove="onBrushPointerMove"
        @pointerup="onBrushPointerUp"
        @pointercancel="onBrushPointerUp"
      />
      <div v-if="hasSelection && !eraseMode" class="float-bar">
        <button type="button" @click="poster.sendBackwards(); refreshFlags()">下移</button>
        <button type="button" @click="poster.bringForward(); refreshFlags()">上移</button>
        <button type="button" class="danger" @click="poster.deleteActive(); refreshFlags()">删除</button>
      </div>
    </main>

    <footer class="editor-footer">
      <div v-if="eraseMode" class="erase-row">
        <span class="erase-label">笔刷</span>
        <van-slider v-model="brushSize" :min="8" :max="72" class="erase-slider" />
        <span class="erase-size">{{ brushSize }}</span>
        <button type="button" class="erase-link" @click="clearBrush">清空</button>
        <button type="button" class="erase-link" @click="exitEraseMode">取消</button>
        <button type="button" class="erase-apply" :disabled="!hasBrushStroke" @click="applyBrushErase">
          开始擦除
        </button>
      </div>

      <div v-else class="history-row">
        <button type="button" :disabled="!canUndo" @click="onUndo">
          <van-icon name="revoke" />
          <span>撤销</span>
        </button>
        <button type="button" :disabled="!canRedo" @click="onRedo">
          <van-icon name="replay" />
          <span>重做</span>
        </button>
        <span class="spacer" />
        <button type="button" class="ai-btn" @click="confirmExtract">
          <van-icon name="aim" />
          <span>智能提取</span>
        </button>
      </div>

      <div class="tool-bar-wrap">
        <nav class="tool-bar">
          <button
            v-for="item in bottomTools"
            :key="item.key"
            type="button"
            class="tool"
            :class="{ active: item.key === 'erase' && eraseMode }"
            @click="onTool(item.key)"
          >
            <van-icon :name="item.icon" size="20" />
            <span>{{ item.label }}</span>
          </button>
        </nav>
      </div>
    </footer>

    <van-popup v-model:show="panelModel" position="bottom" round :style="{ minHeight: '32%' }">
      <div v-if="panel === 'text'" class="sheet">
        <h3>文字</h3>
        <van-field v-model="draftText" rows="2" autosize type="textarea" placeholder="请输入文案" />
        <div class="row">
          <span>字号</span>
          <van-slider v-model="draftFontSize" :min="12" :max="72" />
          <span>{{ draftFontSize }}</span>
        </div>
        <div class="row">
          <span>颜色</span>
          <input v-model="draftColor" type="color" />
        </div>
        <van-button block type="primary" @click="applyDraftText">应用到画布</van-button>
      </div>
      <div v-else-if="panel === 'sticker'" class="sheet">
        <h3>贴纸 / 素材</h3>
        <div class="sticker-grid">
          <button
            v-for="item in STICKER_CATALOG"
            :key="item.id"
            type="button"
            class="sticker"
            @click="addSticker(item.src)"
          >
            <img :src="item.src" :alt="item.name" />
            <span>{{ item.name }}</span>
          </button>
        </div>
      </div>
    </van-popup>

    <input
      ref="fileInputRef"
      class="file-input"
      type="file"
      accept="image/*"
      @change="onPickFile"
    />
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

  .ghost,
  .save {
    border: 0;
    background: transparent;
    font-size: 15px;
  }

  .save {
    color: #1989fa;
    font-weight: 600;
  }
}

.workspace {
  position: relative;
  flex: 1 1 auto;
  min-height: 0;
  margin: 8px 12px;
  overflow: hidden;
  background: #e8e8e8;
  border-radius: 8px;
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
  }
}

.float-bar {
  position: absolute;
  top: 10px;
  left: 50%;
  z-index: 3;
  display: flex;
  gap: 8px;
  padding: 6px 10px;
  background: #fff;
  border-radius: 20px;
  box-shadow: 0 2px 8px rgb(0 0 0 / 12%);
  transform: translateX(-50%);

  button {
    border: 0;
    background: transparent;
    font-size: 13px;
  }

  .danger {
    color: #ee0a24;
  }
}

.editor-footer {
  flex-shrink: 0;
  background: #fff;
  border-top: 1px solid #ebedf0;
  padding-bottom: var(--poster-safe-bottom);
}

.history-row,
.erase-row {
  display: flex;
  gap: 8px;
  align-items: center;
  padding: 8px 10px 4px;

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
    padding: 5px 10px;
    border-radius: 14px;
    background: #e8f3ff;
    color: #1989fa;
    font-weight: 600;
  }

  .spacer {
    flex: 1;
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

.tool-bar-wrap {
  width: 100%;
  overflow: hidden;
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
      color: #ee0a24;
      font-weight: 600;
    }
  }
}

.sheet {
  padding: 16px;

  h3 {
    margin: 0 0 12px;
    font-size: 16px;
  }

  .row {
    display: flex;
    gap: 12px;
    align-items: center;
    margin: 12px 0;
  }
}

.sticker-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 10px;

  .sticker {
    display: flex;
    flex-direction: column;
    gap: 4px;
    align-items: center;
    padding: 8px;
    border: 1px solid #ebedf0;
    border-radius: 8px;
    background: #fff;

    img {
      width: 100%;
      height: 36px;
      object-fit: contain;
    }

    span {
      font-size: 12px;
      color: #646566;
    }
  }
}

.file-input {
  display: none;
}
</style>
