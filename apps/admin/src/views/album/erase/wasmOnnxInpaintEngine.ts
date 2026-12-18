/**
 * WebView 内 ONNX MI-GAN 擦除
 * 职责：实现 InpaintEngine；推理在 Web Worker；mask 极性 0=洞 / 255=保留
 * 适用：灯箱擦除主路径
 */
import type { InpaintEngine, InpaintProgress, InpaintResult } from "./inpaintEngine";
import { loadMiganModelBuffer } from "./miganModel";
import { getAlbumInferenceClient } from "../workers/albumInferenceClient";

/** 创建 WASM ONNX 擦除引擎（门面不变；内部走 albumInference Worker） */
export function createWasmOnnxInpaintEngine(): InpaintEngine {
  let loadPromise: Promise<void> | null = null;

  return {
    async erase(source, hostMask, onProgress) {
      const bitmap = await createImageBitmap(source);
      const naturalWidth = bitmap.width;
      const naturalHeight = bitmap.height;
      if (!naturalWidth || !naturalHeight) {
        bitmap.close();
        throw new Error("migan_invalid_image");
      }
      const maskChw = hostBrushToMaskChw(hostMask, naturalWidth, naturalHeight);
      // 放大后小圈映射到原图像素可能很少；4 足以区分误触
      if (countHoles(maskChw) < 4) {
        bitmap.close();
        throw new Error("migan_no_brush");
      }
      try {
        return await runInpaintWorker(
          bitmap,
          naturalWidth,
          naturalHeight,
          maskChw,
          ensureModelLoaded,
          onProgress
        );
      } finally {
        bitmap.close();
      }
    }
  };

  function ensureModelLoaded(onProgress?: InpaintProgress): Promise<void> {
    if (!loadPromise) {
      loadPromise = (async () => {
        const client = getAlbumInferenceClient();
        const buffer = await loadMiganModelBuffer(percent => {
          onProgress?.(`下载擦除模型 ${percent}%`);
        });
        // transfer 会 detach buffer；Cache Storage 仍保留副本
        await client.loadInpaintModel(buffer, {
          gpu: true,
          onProgress: status => onProgress?.(status)
        });
      })().catch(error => {
        loadPromise = null;
        throw error;
      });
    }
    return loadPromise;
  }
}

async function runInpaintWorker(
  bitmap: ImageBitmap,
  width: number,
  height: number,
  maskChw: Uint8Array,
  ensureModelLoaded: (onProgress?: InpaintProgress) => Promise<void>,
  onProgress?: InpaintProgress
): Promise<InpaintResult> {
  onProgress?.("加载擦除模型…");
  await ensureModelLoaded(onProgress);

  onProgress?.("准备图像…");
  const image = bitmapToImageData(bitmap, width, height);
  const mask = maskChwToImageData(maskChw, width, height);

  const client = getAlbumInferenceClient();
  const blob = await client.inpaint(image, mask, status => onProgress?.(status));
  const dataUrl = await blobToDataUrl(blob);
  return { dataUrl, width, height, blob };
}

function bitmapToImageData(bitmap: ImageBitmap, width: number, height: number): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) throw new Error("migan_canvas_unavailable");
  ctx.drawImage(bitmap, 0, 0);
  return ctx.getImageData(0, 0, width, height);
}

function maskChwToImageData(mask: Uint8Array, width: number, height: number): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const v = mask[i];
    const p = i * 4;
    data[p] = v;
    data[p + 1] = v;
    data[p + 2] = v;
    data[p + 3] = 255;
  }
  return new ImageData(data, width, height);
}

function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("migan_empty_output"));
    reader.readAsDataURL(blob);
  });
}

/**
 * 显示层笔迹 → 原图 mask
 * 灯箱 fit 后 zoom 框与图同比例无 letterbox，按宽高比直接缩放即可
 */
function hostBrushToMaskChw(
  hostMask: ImageData,
  naturalWidth: number,
  naturalHeight: number
): Uint8Array {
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
  const downscaling = hw > naturalWidth || hh > naturalHeight;
  nctx.imageSmoothingEnabled = !downscaling;
  nctx.drawImage(hostCanvas, 0, 0, hw, hh, 0, 0, naturalWidth, naturalHeight);
  const nat = nctx.getImageData(0, 0, naturalWidth, naturalHeight);
  const mask = new Uint8Array(naturalWidth * naturalHeight);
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
