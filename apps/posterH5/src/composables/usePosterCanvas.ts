/**
 * Fabric 画布编排
 * 职责：底图、文字/贴纸图层、历史、擦除换底、AI 全量替换、选中态样式/图层/裁剪
 * why 历史用 dataURL JSON：blob: URL 在 revoke 后无法 undo 还原
 * why 裁剪用 absolutePositioned clipPath：视口固定在原图显示框，拖拽/缩放图片换显示部位
 */
import { fabric } from "fabric"
import type { ExtractedTextLayer } from "@/api/posterEdit"
import type { BackgroundFit } from "@/utils/miganInpaint"
import {
  applyPosterSelectionStyle,
  restorePosterSelectionStyle,
  setPosterSelectionDeleteHook
} from "@/utils/posterSelectionStyle"

const MAX_HISTORY = 30
const EXPORT_MULTIPLIER = 2
/** 去掉已有项目符号/序号，便于切换排序样式 */
const LIST_PREFIX_RE = /^(?:[•·\-]\s+|\d+\.\s+|[a-zA-Z]\.\s+)/

type HistorySnapshot = string
type PosterRole = "background" | "text" | "sticker"

export type TextListStyle = "bullet" | "number" | "letter"
export type TextDirection = "horizontal" | "vertical"
export type CropFrame = { left: number; top: number; width: number; height: number }
export type CropSession = { cropFrame: CropFrame; materialFrame: CropFrame }

export interface PosterLayerItem {
  id: string
  kind: "text" | "image"
  label: string
  /** 图片缩略用 src；文字为空 */
  preview?: string
}

export interface PosterCanvasApi {
  mount: (el: HTMLCanvasElement, width: number, height: number) => void
  dispose: () => void
  resizeHost: (width: number, height: number) => void
  hasContent: () => boolean
  loadBackgroundFromFile: (file: Blob, keepOverlays: boolean) => Promise<void>
  getSourceFile: () => Blob | null
  getBackgroundFit: () => BackgroundFit | null
  replaceBackgroundKeepingOverlays: (backgroundUrl: string) => Promise<void>
  /**
   * 整画布纯色/透明背景：清掉底图，保留文字与贴纸
   * @param color 色值；null/空串表示透明
   */
  setArtboardBackground: (color: string | null) => void
  setInteractionEnabled: (enabled: boolean) => void
  addText: (text?: string) => void
  addSticker: (src: string) => Promise<void>
  /** 用本地图替换当前选中贴纸 */
  replaceActiveSticker: (src: string) => Promise<void>
  deleteActive: () => void
  deleteById: (id: string) => void
  selectById: (id: string) => void
  discardSelection: () => void
  duplicateActive: () => void
  listTextLayers: () => PosterLayerItem[]
  listImageLayers: () => PosterLayerItem[]
  getActiveKind: () => "text" | "image" | null
  applyTextStyle: (patch: Record<string, unknown>) => void
  /** 排版对齐：强制加宽文本框，否则单行看不出左右对齐 */
  applyTextAlign: (align: "left" | "center" | "right") => void
  setTextDirection: (dir: TextDirection) => void
  getTextDirection: () => TextDirection
  /** 给当前文字行加无序/数字/字母前缀 */
  applyTextListStyle: (style: TextListStyle) => void
  bringForward: () => void
  sendBackwards: () => void
  bringToFront: () => void
  sendToBack: () => void
  flipActive: (axis: "x" | "y") => void
  nudgeActive: (dx: number, dy: number) => void
  /**
   * 进入裁剪：清掉 clip 以显示完整素材框；裁剪框可拖改，退出时再写入 clip
   * @returns 素材框 + 初始裁剪框；非贴纸选中时 null
   */
  enterCrop: () => CropSession | null
  /** 拖改裁剪框时由页面同步 */
  setCropFrame: (frame: CropFrame) => void
  exitCrop: () => void
  isCropping: () => boolean
  getCropFrame: () => CropFrame | null
  getMaterialFrame: () => CropFrame | null
  onCropFramesChange: (cb: (session: CropSession | null) => void) => () => void
  canUndo: () => boolean
  canRedo: () => boolean
  undo: () => void
  redo: () => void
  exportPngDataUrl: (multiplier?: number) => string
  exportPngBlob: (multiplier?: number) => Promise<Blob>
  /** 当前画布 Fabric JSON（含 posterRole / posterId） */
  getCanvasJson: () => string
  /** 从设计稿 JSON 恢复画布并重置历史 */
  loadCanvasJson: (json: string) => Promise<void>
  /** 列表封面：低倍率 JPEG data URL */
  exportCoverDataUrl: () => string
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

function stripListPrefixes(text: string) {
  return text
    .split("\n")
    .map(line => line.replace(LIST_PREFIX_RE, ""))
    .join("\n")
}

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

function nextPosterId(role: PosterRole) {
  return `${role}-${Date.now()}-${Math.floor(Math.random() * 1e4)}`
}

function readRole(obj: fabric.Object | null | undefined): PosterRole | null {
  const role = (obj as fabric.Object & { posterRole?: string } | null)?.posterRole
  if (role === "text" || role === "sticker" || role === "background") return role
  return null
}

function readId(obj: fabric.Object): string {
  const raw = (obj as fabric.Object & { posterId?: string }).posterId
  if (raw) return raw
  const id = nextPosterId(readRole(obj) || "sticker")
  ;(obj as fabric.Object & { posterId: string }).posterId = id
  return id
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
  /** 裁剪交互中不入栈，退出裁剪时再写一次 */
  let historyPaused = false
  let sourceFile: Blob | null = null
  let cropFrame: CropFrame | null = null
  let materialFrame: CropFrame | null = null
  let cropTargetId: string | null = null
  const selectionListeners = new Set<(obj: fabric.Object | null) => void>()
  const historyListeners = new Set<() => void>()
  const cropFrameListeners = new Set<(session: CropSession | null) => void>()

  function emitSelection() {
    selectionListeners.forEach(fn => fn(canvas?.getActiveObject() ?? null))
  }

  function emitHistory() {
    historyListeners.forEach(fn => fn())
  }

  function emitCropFrames() {
    const session =
      cropFrame && materialFrame ? { cropFrame: { ...cropFrame }, materialFrame: { ...materialFrame } } : null
    cropFrameListeners.forEach(fn => fn(session))
  }

  function canvasJson() {
    return JSON.stringify(canvas?.toJSON(["posterRole", "posterId", "posterTextDir"]) ?? {})
  }

  function pushHistory() {
    if (!canvas || applyingHistory || historyPaused) return
    const json = canvasJson()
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

  function readObjectBounds(obj: fabric.Object): CropFrame {
    // 裁剪中已去掉 clip，用完整素材包围盒作为素材框
    const rect = obj.getBoundingRect(true, true)
    return {
      left: rect.left,
      top: rect.top,
      width: Math.max(8, rect.width),
      height: Math.max(8, rect.height)
    }
  }

  function refreshMaterialFrame() {
    if (!cropTargetId) return
    const obj = findById(cropTargetId)
    if (!obj) return
    materialFrame = readObjectBounds(obj)
    emitCropFrames()
  }

  function readFullImageSize(img: fabric.Image) {
    const el = img.getElement() as HTMLImageElement | undefined
    const fullW = el?.naturalWidth || el?.width || img.width || 1
    const fullH = el?.naturalHeight || el?.height || img.height || 1
    return { fullW, fullH }
  }

  /**
   * 素材列表缩略图：按当前 cropX/Y 裁切区域导出，避免列表仍显示完整原图
   */
  function buildCroppedPreview(img: fabric.Image): string {
    const el = img.getElement?.() as CanvasImageSource | undefined
    if (!el) return img.getSrc?.() || ""
    const cropX = img.cropX || 0
    const cropY = img.cropY || 0
    const cropW = Math.max(1, img.width || 1)
    const cropH = Math.max(1, img.height || 1)
    const maxSide = 144
    const scale = Math.min(1, maxSide / Math.max(cropW, cropH))
    const outW = Math.max(1, Math.round(cropW * scale))
    const outH = Math.max(1, Math.round(cropH * scale))
    const canvasEl = document.createElement("canvas")
    canvasEl.width = outW
    canvasEl.height = outH
    const ctx = canvasEl.getContext("2d")
    if (!ctx) return img.getSrc?.() || ""
    try {
      ctx.drawImage(el, cropX, cropY, cropW, cropH, 0, 0, outW, outH)
      return canvasEl.toDataURL("image/png")
    } catch {
      return img.getSrc?.() || ""
    }
  }

  /**
   * 退出裁剪：把裁剪框写回 Image.cropX/Y，对象本身变为裁切后尺寸
   * why 不用长期 clipPath：选中框会按完整素材算，看起来仍像未裁剪
   */
  function applyCropToImage(img: fabric.Image, frame: CropFrame, mat: CropFrame) {
    const { fullW, fullH } = readFullImageSize(img)
    const ratioX = frame.left - mat.left
    const ratioY = frame.top - mat.top
    const cropX = Math.max(0, Math.min(fullW - 1, (ratioX / mat.width) * fullW))
    const cropY = Math.max(0, Math.min(fullH - 1, (ratioY / mat.height) * fullH))
    const cropW = Math.max(1, Math.min(fullW - cropX, (frame.width / mat.width) * fullW))
    const cropH = Math.max(1, Math.min(fullH - cropY, (frame.height / mat.height) * fullH))

    img.clipPath = undefined
    img.set({
      cropX,
      cropY,
      width: cropW,
      height: cropH
    })
    img.setCoords()
    // 对齐到裁剪框位置，避免裁切后对象跳开
    const next = img.getBoundingRect(true, true)
    img.set({
      left: (img.left || 0) + (frame.left - next.left),
      top: (img.top || 0) + (frame.top - next.top)
    })
    img.setCoords()
  }

  /** 进入裁剪：恢复完整素材像素，并把原先可见区定为初始裁剪框 */
  function expandImageForCrop(img: fabric.Image) {
    const { fullW, fullH } = readFullImageSize(img)
    const prevCropX = img.cropX || 0
    const prevCropY = img.cropY || 0
    const visible = img.getBoundingRect(true, true)

    img.clipPath = undefined
    img.set({
      cropX: 0,
      cropY: 0,
      width: fullW,
      height: fullH
    })
    img.setCoords()
    const fullBr = img.getBoundingRect(true, true)
    // 让原先裁切区在完整图上的位置仍落在原可见框
    const offsetX = fullBr.width * (prevCropX / fullW)
    const offsetY = fullBr.height * (prevCropY / fullH)
    img.set({
      left: (img.left || 0) + (visible.left - (fullBr.left + offsetX)),
      top: (img.top || 0) + (visible.top - (fullBr.top + offsetY))
    })
    img.setCoords()
    return visible
  }

  function onCropTransform(e: fabric.IEvent) {
    if (!cropTargetId) return
    const target = e.target
    if (!target || readId(target) !== cropTargetId) return
    refreshMaterialFrame()
  }

  function detachCropListeners() {
    canvas?.off("object:moving", onCropTransform)
    canvas?.off("object:scaling", onCropTransform)
    canvas?.off("object:rotating", onCropTransform)
  }

  function readTextDir(obj: fabric.Object | null | undefined): TextDirection {
    const dir = (obj as fabric.Object & { posterTextDir?: TextDirection } | null)?.posterTextDir
    return dir === "vertical" ? "vertical" : "horizontal"
  }

  function loadJson(json: string) {
    if (!canvas) return
    applyingHistory = true
    canvas.loadFromJSON(json, () => {
      canvas?.getObjects().forEach(restorePosterSelectionStyle)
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
      posterRole: "background",
      posterId: "background"
    } as fabric.IObjectOptions & { posterRole: string; posterId: string })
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

  function findById(id: string) {
    return canvas?.getObjects().find(obj => readId(obj) === id) ?? null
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
      setPosterSelectionDeleteHook(() => {
        pushHistory()
        emitSelection()
      })
      // fabric 进入输入态会 hasControls=false；强制保留选中框与控制点
      canvas.on("text:editing:entered", opt => {
        const target = opt.target as fabric.IText | undefined
        if (!target) return
        target.set({
          hasControls: true,
          hasBorders: true,
          selectable: true
        })
        canvas?.setActiveObject(target)
        canvas?.requestRenderAll()
        emitSelection()
      })
      canvas.on("text:editing:exited", opt => {
        const target = opt.target
        // exitEditing 会 selected=false，补回选中以保留选中框
        if (target && canvas) {
          canvas.setActiveObject(target)
          canvas.requestRenderAll()
        }
        emitSelection()
        pushHistory()
      })
      pushHistory()
    },

    dispose() {
      detachCropListeners()
      setPosterSelectionDeleteHook(null)
      canvas?.dispose()
      canvas = null
      history = []
      historyIndex = -1
      sourceFile = null
      cropFrame = null
      materialFrame = null
      cropTargetId = null
      historyPaused = false
    },

    resizeHost(width, height) {
      hostW = width
      hostH = height
      canvas?.setDimensions({ width, height })
      canvas?.requestRenderAll()
    },

    hasContent() {
      const fill = canvas?.backgroundColor
      const hasFill = typeof fill === "string" && fill.length > 0
      return Boolean(canvas?.backgroundImage) || hasFill || (canvas?.getObjects().length ?? 0) > 0
    },

    getSourceFile() {
      return sourceFile
    },

    getBackgroundFit() {
      const bg = canvas?.backgroundImage as fabric.Image | undefined
      if (!bg) return null
      const nw = bg.width || 0
      const nh = bg.height || 0
      if (!nw || !nh) return null
      return calcFit(nw, nh)
    },

    async replaceBackgroundKeepingOverlays(backgroundUrl) {
      if (!canvas) return
      const img = await loadImage(backgroundUrl)
      fitObjectToHost(img, img.width || 1, img.height || 1)
      if (backgroundUrl.startsWith("data:")) {
        const res = await fetch(backgroundUrl)
        sourceFile = await res.blob()
      }
      pushHistory()
    },

    setArtboardBackground(color) {
      if (!canvas) return
      const next = color && color.trim() ? color.trim() : ""
      // 纯色/透明占满画布：去掉图片底，文字贴纸保留
      canvas.backgroundImage = undefined
      canvas.backgroundColor = next
      canvas.requestRenderAll()
      sourceFile = null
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
      if (!keepOverlays) {
        canvas.clear()
        canvas.backgroundColor = "#ffffff"
      }
      fitObjectToHost(img, img.width || 1, img.height || 1)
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
        posterRole: "text",
        posterId: nextPosterId("text"),
        posterTextDir: "horizontal"
      } as fabric.ITextOptions & { posterRole: string; posterId: string; posterTextDir: TextDirection })
      applyPosterSelectionStyle(itext, "text")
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
        posterRole: "sticker",
        posterId: nextPosterId("sticker")
      } as fabric.IObjectOptions & { posterRole: string; posterId: string })
      applyPosterSelectionStyle(img, "image")
      canvas.add(img)
      canvas.setActiveObject(img)
      canvas.requestRenderAll()
      pushHistory()
    },

    async replaceActiveSticker(src) {
      if (!canvas) return
      const active = canvas.getActiveObject()
      if (!active || readRole(active) !== "sticker") return
      const next = await loadImage(src)
      const maxSide = Math.max((active.width || 1) * (active.scaleX || 1), 40)
      const scale = Math.min(maxSide / (next.width || 1), maxSide / (next.height || 1))
      next.set({
        left: active.left,
        top: active.top,
        scaleX: scale,
        scaleY: scale,
        angle: active.angle,
        posterRole: "sticker",
        posterId: readId(active)
      } as fabric.IObjectOptions & { posterRole: string; posterId: string })
      applyPosterSelectionStyle(next, "image")
      canvas.remove(active)
      canvas.add(next)
      canvas.setActiveObject(next)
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

    deleteById(id) {
      const obj = findById(id)
      if (!canvas || !obj) return
      canvas.remove(obj)
      if (canvas.getActiveObject() === obj) canvas.discardActiveObject()
      canvas.requestRenderAll()
      pushHistory()
      emitSelection()
    },

    selectById(id) {
      const obj = findById(id)
      if (!canvas || !obj) return
      canvas.setActiveObject(obj)
      canvas.requestRenderAll()
      emitSelection()
    },

    discardSelection() {
      canvas?.discardActiveObject()
      canvas?.requestRenderAll()
      emitSelection()
    },

    duplicateActive() {
      const active = canvas?.getActiveObject()
      if (!canvas || !active) return
      active.clone((cloned: fabric.Object) => {
        if (!canvas) return
        const role = readRole(active) || "sticker"
        cloned.set({
          left: (active.left || 0) + 16,
          top: (active.top || 0) + 16,
          posterRole: role,
          posterId: nextPosterId(role)
        } as fabric.IObjectOptions & { posterRole: string; posterId: string })
        restorePosterSelectionStyle(cloned)
        canvas.add(cloned)
        canvas.setActiveObject(cloned)
        canvas.requestRenderAll()
        pushHistory()
        emitSelection()
      })
    },

    listTextLayers() {
      if (!canvas) return []
      return canvas
        .getObjects()
        .filter(obj => readRole(obj) === "text")
        .map(obj => {
          const text = (obj as fabric.IText).text || "文字"
          return {
            id: readId(obj),
            kind: "text" as const,
            label: text.slice(0, 12) || "文字"
          }
        })
    },

    listImageLayers() {
      if (!canvas) return []
      return canvas
        .getObjects()
        .filter(obj => readRole(obj) === "sticker")
        .map(obj => {
          const img = obj as fabric.Image
          return {
            id: readId(obj),
            kind: "image" as const,
            label: "图片",
            preview: buildCroppedPreview(img)
          }
        })
    },

    getActiveKind() {
      const role = readRole(canvas?.getActiveObject() ?? null)
      if (role === "text") return "text"
      if (role === "sticker") return "image"
      return null
    },

    applyTextStyle(patch) {
      const obj = canvas?.getActiveObject() as fabric.IText | null
      if (!canvas || !obj || readRole(obj) !== "text") return
      obj.set(patch)
      canvas.requestRenderAll()
      pushHistory()
    },

    applyTextAlign(align) {
      const obj = canvas?.getActiveObject() as fabric.IText | null
      if (!canvas || !obj || readRole(obj) !== "text") return
      // why 加宽：IText 默认 width≈文字宽，左/中/右对齐视觉无差异
      const measured = Math.max(Number(obj.width) || 0, (obj.text?.length || 1) * (Number(obj.fontSize) || 28) * 0.6)
      const boxW = Math.max(measured + 8, Math.min(hostW * 0.72, Math.max(measured * 1.6, 120)))
      obj.set({ width: boxW, textAlign: align })
      obj.initDimensions?.()
      obj.setCoords()
      canvas.requestRenderAll()
      pushHistory()
    },

    setTextDirection(dir) {
      const obj = canvas?.getActiveObject() as fabric.IText | null
      if (!canvas || !obj || readRole(obj) !== "text") return
      const current = readTextDir(obj)
      if (current === dir) return
      const raw = obj.text || ""
      const next =
        dir === "vertical"
          ? raw.replace(/\n/g, "").split("").join("\n")
          : raw.split("\n").join("")
      ;(obj as fabric.IText & { posterTextDir: TextDirection }).posterTextDir = dir
      obj.set({ text: next })
      obj.initDimensions?.()
      obj.setCoords()
      canvas.requestRenderAll()
      pushHistory()
    },

    getTextDirection() {
      return readTextDir(canvas?.getActiveObject() ?? null)
    },

    applyTextListStyle(style) {
      const obj = canvas?.getActiveObject() as fabric.IText | null
      if (!canvas || !obj || readRole(obj) !== "text") return
      const lines = stripListPrefixes(obj.text || "").split("\n")
      const next = lines
        .map((line, index) => {
          if (!line) return line
          if (style === "bullet") return `• ${line}`
          if (style === "number") return `${index + 1}. ${line}`
          return `${String.fromCharCode(97 + (index % 26))}. ${line}`
        })
        .join("\n")
      obj.set("text", next)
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

    bringToFront() {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      canvas.bringToFront(obj)
      canvas.requestRenderAll()
      pushHistory()
    },

    sendToBack() {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      canvas.sendToBack(obj)
      canvas.requestRenderAll()
      pushHistory()
    },

    flipActive(axis) {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      if (axis === "x") obj.set("flipX", !obj.flipX)
      else obj.set("flipY", !obj.flipY)
      canvas.requestRenderAll()
      pushHistory()
    },

    nudgeActive(dx, dy) {
      const obj = canvas?.getActiveObject()
      if (!canvas || !obj) return
      obj.set({
        left: (obj.left || 0) + dx,
        top: (obj.top || 0) + dy
      })
      obj.setCoords()
      canvas.requestRenderAll()
      pushHistory()
    },

    enterCrop() {
      if (!canvas) return null
      api.exitCrop()
      const obj = canvas.getActiveObject()
      if (!obj || readRole(obj) !== "sticker") return null
      const img = obj as fabric.Image
      // 恢复完整原图；初始裁剪框=当前已裁切可见区
      const visible = expandImageForCrop(img)
      canvas.requestRenderAll()
      materialFrame = readObjectBounds(img)
      cropFrame = {
        left: visible.left,
        top: visible.top,
        width: Math.max(8, visible.width),
        height: Math.max(8, visible.height)
      }
      cropTargetId = readId(img)
      historyPaused = true
      canvas.on("object:moving", onCropTransform)
      canvas.on("object:scaling", onCropTransform)
      canvas.on("object:rotating", onCropTransform)
      emitCropFrames()
      return {
        cropFrame: { ...cropFrame },
        materialFrame: { ...materialFrame! }
      }
    },

    setCropFrame(frame) {
      if (!cropTargetId) return
      cropFrame = {
        left: frame.left,
        top: frame.top,
        width: Math.max(24, frame.width),
        height: Math.max(24, frame.height)
      }
      emitCropFrames()
    },

    exitCrop() {
      if (!cropFrame && !cropTargetId) return
      const obj = cropTargetId ? findById(cropTargetId) : null
      if (obj && cropFrame && materialFrame && readRole(obj) === "sticker") {
        applyCropToImage(obj as fabric.Image, cropFrame, materialFrame)
        canvas?.requestRenderAll()
      }
      detachCropListeners()
      cropFrame = null
      materialFrame = null
      cropTargetId = null
      emitCropFrames()
      if (historyPaused) {
        historyPaused = false
        pushHistory()
      }
    },

    isCropping() {
      return Boolean(cropFrame && cropTargetId)
    },

    getCropFrame() {
      return cropFrame ? { ...cropFrame } : null
    },

    getMaterialFrame() {
      return materialFrame ? { ...materialFrame } : null
    },

    onCropFramesChange(cb) {
      cropFrameListeners.add(cb)
      return () => cropFrameListeners.delete(cb)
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

    getCanvasJson() {
      return canvasJson()
    },

    loadCanvasJson(json: string) {
      return new Promise<void>(resolve => {
        if (!canvas) {
          resolve()
          return
        }
        applyingHistory = true
        canvas.loadFromJSON(json, () => {
          canvas?.getObjects().forEach(restorePosterSelectionStyle)
          canvas?.renderAll()
          applyingHistory = false
          history = [json]
          historyIndex = 0
          emitSelection()
          emitHistory()
          resolve()
        })
      })
    },

    /**
     * 列表封面：JPEG + 低倍率，控制入库体积
     */
    exportCoverDataUrl() {
      if (!canvas) return ""
      return canvas.toDataURL({
        format: "jpeg",
        quality: 0.72,
        multiplier: 0.35,
        enableRetinaScaling: false
      })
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
          posterRole: "text",
          posterId: nextPosterId("text"),
          posterTextDir: "horizontal"
        } as fabric.ITextOptions & { posterRole: string; posterId: string; posterTextDir: TextDirection })
        applyPosterSelectionStyle(itext, "text")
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
