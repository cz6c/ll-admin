/**
 * Fabric 画布编排
 * 职责：底图、文字/贴纸、历史（dataURL 持久化）、换底保留叠加、AI 全量替换、画笔擦除换底、导出
 * why 历史用 dataURL：blob: URL 在 revoke 后无法 undo 还原
 */
import { fabric } from "fabric"
import type { ExtractedTextLayer } from "@/api/posterEdit"
import type { BackgroundFit } from "@/utils/miganInpaint"

const MAX_HISTORY = 30
const EXPORT_MULTIPLIER = 2

type HistorySnapshot = string

export interface PosterCanvasApi {
  mount: (el: HTMLCanvasElement, width: number, height: number) => void
  dispose: () => void
  resizeHost: (width: number, height: number) => void
  hasContent: () => boolean
  /** 用户选图载入；同时缓存源文件供智能提取 / 擦除 */
  loadBackgroundFromFile: (file: Blob, keepOverlays: boolean) => Promise<void>
  /** 当前编辑的初始源文件（选图/提取/擦除后更新） */
  getSourceFile: () => Blob | null
  /** 底图在宿主上的 fit，供画笔 mask 反变换 */
  getBackgroundFit: () => BackgroundFit | null
  /** 仅换底图，保留文字/贴纸；擦除完成后用 */
  replaceBackgroundKeepingOverlays: (backgroundUrl: string) => Promise<void>
  /** 擦除模式开关：禁用选中与对象交互，避免画笔点到图层 */
  setInteractionEnabled: (enabled: boolean) => void
  addText: (text?: string) => void
  addSticker: (src: string) => Promise<void>
  deleteActive: () => void
  bringForward: () => void
  sendBackwards: () => void
  canUndo: () => boolean
  canRedo: () => boolean
  undo: () => void
  redo: () => void
  exportPngDataUrl: (multiplier?: number) => string
  exportPngBlob: (multiplier?: number) => Promise<Blob>
  applyExtractFullReplace: (
    backgroundUrl: string,
    texts: ExtractedTextLayer[],
    naturalWidth: number,
    naturalHeight: number,
    nextSourceFile?: Blob | null
  ) => Promise<void>
  getActiveObject: () => fabric.Object | null
  onSelectionChange: (cb: (obj: fabric.Object | null) => void) => () => void
  onHistoryChange: (cb: () => void) => () => void
  canvas: () => fabric.Canvas | null
}

/**
 * 用 createImageBitmap 烘焙 EXIF 方向，保证预览/擦除/源文件像素一致
 * why：直接 FileReader 进 fabric 与擦除时 createImageBitmap 可能宽高颠倒，笔迹会映偏或几乎无洞
 */
async function normalizeOrientedBlob(file: Blob): Promise<{ blob: Blob; dataUrl: string }> {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement("canvas")
  canvas.width = bitmap.width
  canvas.height = bitmap.height
  const ctx = canvas.getContext("2d")
  if (!ctx) {
    bitmap.close()
    throw new Error("无法处理图片")
  }
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  const dataUrl = canvas.toDataURL("image/png")
  const res = await fetch(dataUrl)
  const blob = await res.blob()
  return { blob, dataUrl }
}

/**
 * 创建海报画布控制器（单页单例用法）
 */
export function createPosterCanvas(): PosterCanvasApi {
  let canvas: fabric.Canvas | null = null
  let hostW = 0
  let hostH = 0
  let history: HistorySnapshot[] = []
  let historyIndex = -1
  let applyingHistory = false
  let sourceFile: Blob | null = null
  const selectionListeners = new Set<(obj: fabric.Object | null) => void>()
  const historyListeners = new Set<() => void>()

  function emitSelection() {
    const obj = canvas?.getActiveObject() ?? null
    selectionListeners.forEach(fn => fn(obj))
  }

  function emitHistory() {
    historyListeners.forEach(fn => fn())
  }

  function pushHistory() {
    if (!canvas || applyingHistory) return
    const json = JSON.stringify(canvas.toJSON(["posterRole"]))
    if (historyIndex >= 0 && history[historyIndex] === json) return
    history = history.slice(0, historyIndex + 1)
    history.push(json)
    if (history.length > MAX_HISTORY) {
      history.shift()
      historyIndex = history.length - 1
    } else {
      historyIndex += 1
    }
    emitHistory()
  }

  function loadJson(json: string) {
    if (!canvas) return
    applyingHistory = true
    canvas.loadFromJSON(json, () => {
      canvas?.renderAll()
      applyingHistory = false
      emitSelection()
      emitHistory()
    })
  }

  function calcFit(naturalW: number, naturalH: number): BackgroundFit {
    const scale = Math.min(hostW / naturalW, hostH / naturalH)
    const w = naturalW * scale
    const h = naturalH * scale
    return {
      scale,
      offsetX: (hostW - w) / 2,
      offsetY: (hostH - h) / 2,
      naturalWidth: naturalW,
      naturalHeight: naturalH
    }
  }

  function fitObjectToHost(img: fabric.Image, naturalW: number, naturalH: number) {
    if (!canvas) return
    const fit = calcFit(naturalW, naturalH)
    img.set({
      left: fit.offsetX,
      top: fit.offsetY,
      scaleX: fit.scale,
      scaleY: fit.scale,
      selectable: false,
      evented: false,
      posterRole: "background"
    } as fabric.IObjectOptions & { posterRole: string })
    canvas.setBackgroundImage(img, canvas.renderAll.bind(canvas))
  }

  function loadImage(url: string): Promise<fabric.Image> {
    return new Promise((resolve, reject) => {
      fabric.Image.fromURL(
        url,
        img => {
          if (!img) {
            reject(new Error("图片加载失败"))
            return
          }
          resolve(img)
        },
        { crossOrigin: "anonymous" }
      )
    })
  }

  const api: PosterCanvasApi = {
    mount(el, width, height) {
      hostW = width
      hostH = height
      canvas = new fabric.Canvas(el, {
        width,
        height,
        backgroundColor: "#ffffff",
        preserveObjectStacking: true,
        selection: true
      })
      canvas.on("selection:created", emitSelection)
      canvas.on("selection:updated", emitSelection)
      canvas.on("selection:cleared", emitSelection)
      canvas.on("object:modified", () => pushHistory())
      pushHistory()
    },

    dispose() {
      canvas?.dispose()
      canvas = null
      history = []
      historyIndex = -1
      sourceFile = null
    },

    resizeHost(width, height) {
      hostW = width
      hostH = height
      canvas?.setDimensions({ width, height })
      canvas?.requestRenderAll()
    },

    hasContent() {
      return Boolean(canvas?.backgroundImage) || (canvas?.getObjects().length ?? 0) > 0
    },

    getSourceFile() {
      return sourceFile
    },

    getBackgroundFit() {
      const bg = canvas?.backgroundImage as fabric.Image | undefined
      if (!bg) return null
      // fabric.Image.width/height 为元素固有像素；展示位置由 left/top/scale 决定
      const nw = bg.width || 0
      const nh = bg.height || 0
      if (!nw || !nh) return null
      return calcFit(nw, nh)
    },

    async replaceBackgroundKeepingOverlays(backgroundUrl) {
      if (!canvas) return
      const img = await loadImage(backgroundUrl)
      const nw = img.width || 1
      const nh = img.height || 1
      fitObjectToHost(img, nw, nh)
      if (backgroundUrl.startsWith("data:")) {
        const res = await fetch(backgroundUrl)
        sourceFile = await res.blob()
      }
      pushHistory()
    },

    setInteractionEnabled(enabled) {
      if (!canvas) return
      canvas.selection = enabled
      canvas.skipTargetFind = !enabled
      if (!enabled) {
        canvas.discardActiveObject()
        canvas.requestRenderAll()
      }
      canvas.getObjects().forEach(obj => {
        obj.selectable = enabled
        obj.evented = enabled
      })
    },

    async loadBackgroundFromFile(file, keepOverlays) {
      if (!canvas) return
      const normalized = await normalizeOrientedBlob(file)
      const img = await loadImage(normalized.dataUrl)
      const nw = img.width || 1
      const nh = img.height || 1
      if (!keepOverlays) {
        canvas.clear()
        canvas.backgroundColor = "#ffffff"
      }
      fitObjectToHost(img, nw, nh)
      sourceFile = normalized.blob
      pushHistory()
    },

    addText(text = "双击编辑文案") {
      if (!canvas) return
      const itext = new fabric.IText(text, {
        left: hostW / 2 - 60,
        top: hostH / 2 - 20,
        fontSize: 28,
        fill: "#222222",
        fontFamily: "Microsoft YaHei, sans-serif",
        posterRole: "text"
      } as fabric.ITextOptions & { posterRole: string })
      canvas.add(itext)
      canvas.setActiveObject(itext)
      canvas.requestRenderAll()
      pushHistory()
    },

    async addSticker(src) {
      if (!canvas) return
      const img = await loadImage(src)
      const maxSide = Math.min(hostW, hostH) * 0.28
      const scale = Math.min(maxSide / (img.width || 1), maxSide / (img.height || 1))
      img.set({
        left: hostW / 2 - ((img.width || 0) * scale) / 2,
        top: hostH / 2 - ((img.height || 0) * scale) / 2,
        scaleX: scale,
        scaleY: scale,
        posterRole: "sticker"
      } as fabric.IObjectOptions & { posterRole: string })
      canvas.add(img)
      canvas.setActiveObject(img)
      canvas.requestRenderAll()
      pushHistory()
    },

    deleteActive() {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      canvas.remove(obj)
      canvas.discardActiveObject()
      canvas.requestRenderAll()
      pushHistory()
    },

    bringForward() {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      canvas.bringForward(obj)
      canvas.requestRenderAll()
      pushHistory()
    },

    sendBackwards() {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      canvas.sendBackwards(obj)
      canvas.requestRenderAll()
      pushHistory()
    },

    canUndo() {
      return historyIndex > 0
    },

    canRedo() {
      return historyIndex >= 0 && historyIndex < history.length - 1
    },

    undo() {
      if (historyIndex <= 0) return
      historyIndex -= 1
      loadJson(history[historyIndex])
    },

    redo() {
      if (historyIndex >= history.length - 1) return
      historyIndex += 1
      loadJson(history[historyIndex])
    },

    exportPngDataUrl(multiplier = EXPORT_MULTIPLIER) {
      if (!canvas) return ""
      return canvas.toDataURL({
        format: "png",
        multiplier,
        enableRetinaScaling: true
      })
    },

    async exportPngBlob(multiplier = 1) {
      const dataUrl = api.exportPngDataUrl(multiplier)
      const res = await fetch(dataUrl)
      return res.blob()
    },

    async applyExtractFullReplace(backgroundUrl, texts, naturalWidth, naturalHeight, nextSourceFile) {
      if (!canvas) return
      canvas.clear()
      canvas.backgroundColor = "#ffffff"
      const img = await loadImage(backgroundUrl)
      fitObjectToHost(img, naturalWidth || img.width || 1, naturalHeight || img.height || 1)

      const scale = Math.min(hostW / (naturalWidth || 1), hostH / (naturalHeight || 1))
      const offsetX = (hostW - (naturalWidth || 0) * scale) / 2
      const offsetY = (hostH - (naturalHeight || 0) * scale) / 2

      for (const item of texts) {
        const fontSize = Math.max(12, Math.round((item.fontSize || item.height || 28) * scale))
        const itext = new fabric.IText(item.text || "", {
          left: offsetX + item.x * scale,
          top: offsetY + item.y * scale,
          fontSize,
          fill: item.color || "#222222",
          fontFamily: "Microsoft YaHei, sans-serif",
          posterRole: "text"
        } as fabric.ITextOptions & { posterRole: string })
        canvas.add(itext)
      }
      canvas.discardActiveObject()
      canvas.requestRenderAll()

      if (nextSourceFile) {
        sourceFile = nextSourceFile
      } else if (backgroundUrl.startsWith("data:")) {
        const res = await fetch(backgroundUrl)
        sourceFile = await res.blob()
      }
      pushHistory()
    },

    getActiveObject() {
      return canvas?.getActiveObject() ?? null
    },

    onSelectionChange(cb) {
      selectionListeners.add(cb)
      return () => selectionListeners.delete(cb)
    },

    onHistoryChange(cb) {
      historyListeners.add(cb)
      return () => historyListeners.delete(cb)
    },

    canvas() {
      return canvas
    }
  }

  return api
}
