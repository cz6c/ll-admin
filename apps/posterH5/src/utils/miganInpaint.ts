/**
 * 海报客户端擦除（MI-GAN ONNX）
 * 职责：按文字框或画笔 mask 跑 migan_pipeline_v2
 * why：自写封装，不引入 inpaint-web GPL
 * @note mask 极性：0=洞(擦除)，255=保留；与官方 pipeline / 实测一致
 */
import * as ort from "onnxruntime-web"
import { loadMiganModelBuffer } from "./miganModel"

export interface InpaintBox {
  x: number
  y: number
  width: number
  height: number
}

/** 底图在宿主画布上的 fit（可选；画笔路径会按源图像素自行计算） */
export interface BackgroundFit {
  offsetX: number
  offsetY: number
  scale: number
  naturalWidth: number
  naturalHeight: number
}

const MASK_PAD = 4

let sessionPromise: Promise<ort.InferenceSession> | null = null

/**
 * 对源图按文字框做 MI-GAN 擦除（框坐标为原图像素）
 */
export async function inpaintTextBoxes(
  source: Blob,
  boxes: InpaintBox[],
  onProgress?: (message: string) => void
): Promise<{ dataUrl: string; width: number; height: number }> {
  if (!boxes.length) {
    throw new Error("migan_no_boxes")
  }
  const bitmap = await createImageBitmap(source)
  const width = bitmap.width
  const height = bitmap.height
  if (!width || !height) {
    bitmap.close()
    throw new Error("migan_invalid_image")
  }
  const mask = boxesToMaskChw(boxes, width, height)
  try {
    return await runInpaint(bitmap, width, height, mask, onProgress)
  } finally {
    bitmap.close()
  }
}

/**
 * 宿主画布笔迹 → 原图 mask → 擦除
 * 流程对齐 inpaint-web：先在预览尺寸得到白笔黑底，再 drawImage 缩放到原图像素，白→洞(0)
 * @param hostMask 与编辑区同尺寸 ImageData；alpha>0 为涂抹
 */
export async function inpaintWithHostBrushMask(
  source: Blob,
  hostMask: ImageData,
  _fit?: BackgroundFit | null,
  onProgress?: (message: string) => void
): Promise<{ dataUrl: string; width: number; height: number }> {
  const bitmap = await createImageBitmap(source)
  const naturalWidth = bitmap.width
  const naturalHeight = bitmap.height
  if (!naturalWidth || !naturalHeight) {
    bitmap.close()
    throw new Error("migan_invalid_image")
  }

  const mask = hostBrushToMaskChw(hostMask, naturalWidth, naturalHeight)
  const holeCount = countHoles(mask)
  if (holeCount < 8) {
    bitmap.close()
    throw new Error("migan_no_brush")
  }

  try {
    return await runInpaint(bitmap, naturalWidth, naturalHeight, mask, onProgress)
  } finally {
    bitmap.close()
  }
}

async function runInpaint(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  maskChw: Uint8Array,
  onProgress?: (message: string) => void
): Promise<{ dataUrl: string; width: number; height: number }> {
  onProgress?.("加载擦除模型…")
  const session = await getSession(percent => {
    onProgress?.(`下载擦除模型 ${percent}%`)
  })

  onProgress?.("准备图像…")
  const imageChw = bitmapToRgbChw(bitmap, width, height)
  // 按模型真实输入名绑定，避免 inputNames 顺序变化
  const feeds: Record<string, ort.Tensor> = {
    image: new ort.Tensor("uint8", imageChw, [1, 3, height, width]),
    mask: new ort.Tensor("uint8", maskChw, [1, 1, height, width])
  }

  onProgress?.("正在擦除…")
  const results = await session.run(feeds)
  const out = results.result ?? results[session.outputNames[0]]
  if (!out?.data) {
    throw new Error("migan_empty_output")
  }
  const dataUrl = chwUint8ToPngDataUrl(out.data as Uint8Array, width, height)
  return { dataUrl, width, height }
}

async function getSession(
  onDownloadProgress?: (percent: number) => void
): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/"
      ort.env.wasm.numThreads = 1

      const buffer = await loadMiganModelBuffer(onDownloadProgress)
      const preferWebGpu =
        typeof navigator !== "undefined" &&
        // @ts-expect-error WebGPU 类型在部分 TS lib 未声明
        Boolean(navigator.gpu)

      try {
        return await ort.InferenceSession.create(buffer, {
          executionProviders: preferWebGpu ? ["webgpu", "wasm"] : ["wasm"]
        })
      } catch {
        return ort.InferenceSession.create(buffer, {
          executionProviders: ["wasm"]
        })
      }
    })().catch(error => {
      sessionPromise = null
      throw error
    })
  }
  return sessionPromise
}

function bitmapToRgbChw(bitmap: ImageBitmap, width: number, height: number): Uint8Array {
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d", { willReadFrequently: true })
  if (!ctx) throw new Error("migan_canvas_unavailable")
  ctx.drawImage(bitmap, 0, 0)
  const { data } = ctx.getImageData(0, 0, width, height)
  const size = width * height
  const out = new Uint8Array(3 * size)
  for (let i = 0; i < size; i++) {
    const p = i * 4
    out[i] = data[p]
    out[size + i] = data[p + 1]
    out[2 * size + i] = data[p + 2]
  }
  return out
}

/** 文字框 → mask；0=洞，255=保留 */
function boxesToMaskChw(boxes: InpaintBox[], width: number, height: number): Uint8Array {
  const size = width * height
  const mask = new Uint8Array(size)
  mask.fill(255)
  for (const box of boxes) {
    const x0 = clamp(Math.floor(box.x) - MASK_PAD, 0, width - 1)
    const y0 = clamp(Math.floor(box.y) - MASK_PAD, 0, height - 1)
    const x1 = clamp(Math.ceil(box.x + box.width) + MASK_PAD, 1, width)
    const y1 = clamp(Math.ceil(box.y + box.height) + MASK_PAD, 1, height)
    for (let y = y0; y < y1; y++) {
      const row = y * width
      for (let x = x0; x < x1; x++) {
        mask[row + x] = 0
      }
    }
  }
  return mask
}

/**
 * 宿主笔迹 → 原图 mask（对齐 inpaint-web resizeMark）
 * 1) 宿主尺寸：黑底 + 白笔
 * 2) 按 letterbox 裁出底图区域，缩放到原图像素
 * 3) 白→0(洞)，黑→255(保留)
 */
function hostBrushToMaskChw(
  hostMask: ImageData,
  naturalWidth: number,
  naturalHeight: number
): Uint8Array {
  const hw = hostMask.width
  const hh = hostMask.height
  if (!hw || !hh) {
    const empty = new Uint8Array(naturalWidth * naturalHeight)
    empty.fill(255)
    return empty
  }

  // 与 fabric fitObjectToHost 相同的 contain letterbox
  const scale = Math.min(hw / naturalWidth, hh / naturalHeight)
  const drawW = naturalWidth * scale
  const drawH = naturalHeight * scale
  const offsetX = (hw - drawW) / 2
  const offsetY = (hh - drawH) / 2

  const hostCanvas = document.createElement("canvas")
  hostCanvas.width = hw
  hostCanvas.height = hh
  const hctx = hostCanvas.getContext("2d", { willReadFrequently: true })
  if (!hctx) throw new Error("migan_canvas_unavailable")
  hctx.fillStyle = "#000000"
  hctx.fillRect(0, 0, hw, hh)

  const stroke = hctx.createImageData(hw, hh)
  const src = hostMask.data
  const dst = stroke.data
  for (let i = 0; i < hw * hh; i++) {
    const a = src[i * 4 + 3]
    if (a < 16) continue
    const p = i * 4
    dst[p] = 255
    dst[p + 1] = 255
    dst[p + 2] = 255
    dst[p + 3] = 255
  }
  hctx.putImageData(stroke, 0, 0)

  const natCanvas = document.createElement("canvas")
  natCanvas.width = naturalWidth
  natCanvas.height = naturalHeight
  const nctx = natCanvas.getContext("2d", { willReadFrequently: true })
  if (!nctx) throw new Error("migan_canvas_unavailable")
  nctx.fillStyle = "#000000"
  nctx.fillRect(0, 0, naturalWidth, naturalHeight)
  // 只把底图对应的宿主矩形缩放到原图全幅（与 inpaint-web resizeMark 等价）
  nctx.imageSmoothingEnabled = true
  nctx.drawImage(hostCanvas, offsetX, offsetY, drawW, drawH, 0, 0, naturalWidth, naturalHeight)

  const nat = nctx.getImageData(0, 0, naturalWidth, naturalHeight)
  const mask = new Uint8Array(naturalWidth * naturalHeight)
  for (let i = 0; i < mask.length; i++) {
    // 白笔 → 洞(0)；黑底 → 保留(255)
    mask[i] = nat.data[i * 4] > 127 ? 0 : 255
  }
  return mask
}

function countHoles(mask: Uint8Array): number {
  let n = 0
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) n += 1
  }
  return n
}

function chwUint8ToPngDataUrl(chw: Uint8Array, width: number, height: number): string {
  const size = width * height
  const rgba = new Uint8ClampedArray(size * 4)
  for (let i = 0; i < size; i++) {
    const p = i * 4
    rgba[p] = clampByte(chw[i])
    rgba[p + 1] = clampByte(chw[size + i])
    rgba[p + 2] = clampByte(chw[2 * size + i])
    rgba[p + 3] = 255
  }
  const canvas = document.createElement("canvas")
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext("2d")
  if (!ctx) throw new Error("migan_canvas_unavailable")
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0)
  return canvas.toDataURL("image/png")
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, n))
}

function clampByte(n: number): number {
  if (n > 255) return 255
  if (n < 0) return 0
  return n | 0
}
