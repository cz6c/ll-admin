/**
 * WebView 内 ONNX MI-GAN 擦除
 * 职责：实现 InpaintEngine；mask 极性 0=洞 / 255=保留
 * 适用：灯箱擦除主路径
 */
import * as ort from "onnxruntime-web";
import type { InpaintEngine, InpaintProgress, InpaintResult } from "./inpaintEngine";
import { loadMiganModelBuffer } from "./miganModel";

let sessionPromise: Promise<ort.InferenceSession> | null = null;

/** 创建 WASM ONNX 擦除引擎 */
export function createWasmOnnxInpaintEngine(): InpaintEngine {
  return {
    async erase(source, hostMask, onProgress) {
      const bitmap = await createImageBitmap(source);
      const naturalWidth = bitmap.width;
      const naturalHeight = bitmap.height;
      if (!naturalWidth || !naturalHeight) {
        bitmap.close();
        throw new Error("migan_invalid_image");
      }
      const mask = hostBrushToMaskChw(hostMask, naturalWidth, naturalHeight);
      // 放大后小圈映射到原图像素可能很少；4 足以区分误触
      if (countHoles(mask) < 4) {
        bitmap.close();
        throw new Error("migan_no_brush");
      }
      try {
        return await runInpaint(bitmap, naturalWidth, naturalHeight, mask, onProgress);
      } finally {
        bitmap.close();
      }
    }
  };
}

async function runInpaint(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  maskChw: Uint8Array,
  onProgress?: InpaintProgress
): Promise<InpaintResult> {
  onProgress?.("加载擦除模型…");
  const session = await getSession(percent => {
    onProgress?.(`下载擦除模型 ${percent}%`);
  });
  onProgress?.("准备图像…");
  const imageChw = bitmapToRgbChw(bitmap, width, height);
  const feeds: Record<string, ort.Tensor> = {
    image: new ort.Tensor("uint8", imageChw, [1, 3, height, width]),
    mask: new ort.Tensor("uint8", maskChw, [1, 1, height, width])
  };
  onProgress?.("正在擦除…");
  const results = await session.run(feeds);
  const out = results.result ?? results[session.outputNames[0]];
  if (!out?.data) {
    throw new Error("migan_empty_output");
  }
  const { dataUrl, blob } = chwUint8ToJpeg(out.data as Uint8Array, width, height);
  return { dataUrl, width, height, blob };
}

async function getSession(onDownloadProgress?: (percent: number) => void): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    sessionPromise = (async () => {
      ort.env.wasm.wasmPaths = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.21.0/dist/";
      ort.env.wasm.numThreads = 1;
      const buffer = await loadMiganModelBuffer(onDownloadProgress);
      const preferWebGpu =
        typeof navigator !== "undefined" &&
        // @ts-expect-error WebGPU 在部分 lib 未声明
        Boolean(navigator.gpu);
      try {
        return await ort.InferenceSession.create(buffer, {
          executionProviders: preferWebGpu ? ["webgpu", "wasm"] : ["wasm"]
        });
      } catch {
        return ort.InferenceSession.create(buffer, { executionProviders: ["wasm"] });
      }
    })().catch(error => {
      sessionPromise = null;
      throw error;
    });
  }
  return sessionPromise;
}

function bitmapToRgbChw(bitmap: ImageBitmap, width: number, height: number): Uint8Array {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("migan_canvas_unavailable");
  ctx.drawImage(bitmap, 0, 0);
  const { data } = ctx.getImageData(0, 0, width, height);
  const size = width * height;
  const out = new Uint8Array(3 * size);
  for (let i = 0; i < size; i++) {
    const p = i * 4;
    out[i] = data[p];
    out[size + i] = data[p + 1];
    out[2 * size + i] = data[p + 2];
  }
  return out;
}

/**
 * 显示层笔迹 → 原图 mask
 * 灯箱 fit 后 zoom 框与图同比例无 letterbox，按宽高比直接缩放即可
 */
function hostBrushToMaskChw(hostMask: ImageData, naturalWidth: number, naturalHeight: number): Uint8Array {
  const hw = hostMask.width;
  const hh = hostMask.height;
  if (!hw || !hh) {
    const empty = new Uint8Array(naturalWidth * naturalHeight);
    empty.fill(255);
    return empty;
  }

  const hostCanvas = document.createElement("canvas");
  hostCanvas.width = hw;
  hostCanvas.height = hh;
  const hctx = hostCanvas.getContext("2d", { willReadFrequently: true });
  if (!hctx) throw new Error("migan_canvas_unavailable");
  hctx.fillStyle = "#000000";
  hctx.fillRect(0, 0, hw, hh);
  const stroke = hctx.createImageData(hw, hh);
  const src = hostMask.data;
  const dst = stroke.data;
  for (let i = 0; i < hw * hh; i++) {
    if (src[i * 4 + 3] < 16) continue;
    const p = i * 4;
    dst[p] = 255;
    dst[p + 1] = 255;
    dst[p + 2] = 255;
    dst[p + 3] = 255;
  }
  hctx.putImageData(stroke, 0, 0);

  const natCanvas = document.createElement("canvas");
  natCanvas.width = naturalWidth;
  natCanvas.height = naturalHeight;
  const nctx = natCanvas.getContext("2d", { willReadFrequently: true });
  if (!nctx) throw new Error("migan_canvas_unavailable");
  nctx.fillStyle = "#000000";
  nctx.fillRect(0, 0, naturalWidth, naturalHeight);
  // 放大圈选时 host 大于原图，向下采样；双线性会把小白斑糊没 → 看起来「小圈没效果」
  // 仅在显示层小于原图（上采样）时开平滑
  const downscaling = hw > naturalWidth || hh > naturalHeight;
  nctx.imageSmoothingEnabled = !downscaling;
  nctx.drawImage(hostCanvas, 0, 0, hw, hh, 0, 0, naturalWidth, naturalHeight);
  const nat = nctx.getImageData(0, 0, naturalWidth, naturalHeight);
  const mask = new Uint8Array(naturalWidth * naturalHeight);
  // 下采样边缘可能偏灰：阈值略降，避免小洞被判成保留
  const holeThresh = downscaling ? 32 : 127;
  for (let i = 0; i < mask.length; i++) {
    mask[i] = nat.data[i * 4] > holeThresh ? 0 : 255;
  }
  return mask;
}

function countHoles(mask: Uint8Array): number {
  let n = 0;
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] === 0) n += 1;
  }
  return n;
}

function chwUint8ToJpeg(chw: Uint8Array, width: number, height: number): { dataUrl: string; blob: Blob } {
  const size = width * height;
  const rgba = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    const p = i * 4;
    rgba[p] = clampByte(chw[i]);
    rgba[p + 1] = clampByte(chw[size + i]);
    rgba[p + 2] = clampByte(chw[2 * size + i]);
    rgba[p + 3] = 255;
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("migan_canvas_unavailable");
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  const bin = atob(dataUrl.split(",")[1] || "");
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return { dataUrl, blob: new Blob([bytes], { type: "image/jpeg" }) };
}

function clampByte(n: number): number {
  if (n > 255) return 255;
  if (n < 0) return 0;
  return n | 0;
}
