/**
 * 高清修复 Web Worker
 * 职责：SR load-model / process(tile)；算法对齐 bg2x，回传 Blob
 * 适用：仅 restoreInferenceClient；与擦除 Worker 进程隔离
 */
import * as ort from "onnxruntime-web";
import type { RestoreRunStats, RestoreWorkerEvent, RestoreWorkerRequest } from "./restoreProtocol";
import {
  configureAlbumOrtEnv,
  createOrtSession,
  probeWebGpuAdapter,
  releaseOrtSession,
  warmupOrtSession,
  watchGpuDeviceLoss
} from "../workers/albumOrtEnv";

configureAlbumOrtEnv();

const DEFAULT_TILE_SIZE = 256;
const TILE_SIZE_GRANULARITY = 64;
const MAX_TILE_SIZE = 1024;
const TILE_OVERLAP = 16;
const INFER_TIMEOUT_MS = 300_000;
const MAX_OUTPUT_DIMENSION = 16_384;
const MAX_OUTPUT_PIXELS = 200_000_000;

class AbortError extends Error {
  constructor() {
    super("Processing aborted");
    this.name = "AbortError";
  }
}

let session: ort.InferenceSession | null = null;
let currentModelId: string | null = null;
let currentGpu = false;
let currentSource: Uint8Array | null = null;
let currentTileSize = DEFAULT_TILE_SIZE;
let gpuPreferredLayout: "NCHW" | "NHWC" | undefined;
let wasmExecutionMode: "sequential" | "parallel" | undefined;
let gpuInferTimeoutMs: number | null = null;
let abortRequested = false;
let gpuFailed = false;
let gpuFailedModelId: string | null = null;

const workerScope = self as unknown as { name?: string };
const isOrtPthreadWorker = workerScope.name?.startsWith("em-pthread") ?? false;

function post(event: RestoreWorkerEvent): void {
  const postMessage = self.postMessage.bind(self) as (message: RestoreWorkerEvent) => void;
  postMessage(event);
}

function postProgress(
  requestId: string,
  progress: number,
  status: string,
  tile?: { done: number; total: number },
  stage?: "session" | "fallback"
): void {
  post({ type: "progress", requestId, progress, status, tile, stage });
}

function normalizeTileSize(size?: number): number {
  if (size == null || !Number.isFinite(size)) return DEFAULT_TILE_SIZE;
  const snapped = Math.round(size / TILE_SIZE_GRANULARITY) * TILE_SIZE_GRANULARITY;
  return Math.min(MAX_TILE_SIZE, Math.max(TILE_SIZE_GRANULARITY, snapped));
}

function yieldToEventLoop(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`));
    }, ms);
    promise.then(
      value => {
        clearTimeout(timer);
        resolve(value);
      },
      error => {
        clearTimeout(timer);
        reject(error);
      }
    );
  });
}

function assertOutputSize(w: number, h: number) {
  if (w > MAX_OUTPUT_DIMENSION || h > MAX_OUTPUT_DIMENSION || w * h > MAX_OUTPUT_PIXELS) {
    throw new Error(`restore_output_too_large:${w}x${h}`);
  }
}

async function loadModel(req: Extract<RestoreWorkerRequest, { type: "load-model" }>): Promise<void> {
  const { requestId, modelId, modelData, gpu = true, warmup = true } = req;
  abortRequested = false;
  postProgress(requestId, 0, "加载超分模型…", undefined, "session");

  currentTileSize = normalizeTileSize(req.tileSize);
  gpuPreferredLayout = req.preferredLayout;
  gpuInferTimeoutMs = req.gpuProbeTimeoutMs ?? null;
  wasmExecutionMode = req.wasmExecutionMode;

  if (gpuFailedModelId && gpuFailedModelId !== modelId) {
    gpuFailed = false;
    gpuFailedModelId = null;
  }

  if (
    session &&
    currentModelId === modelId &&
    currentGpu === Boolean(gpu) &&
    !gpuFailed
  ) {
    post({ type: "model-loaded", requestId, modelId, gpu: currentGpu });
    return;
  }

  await releaseOrtSession(session);
  session = null;
  currentModelId = null;
  currentSource = null;

  let effectiveGpu = Boolean(gpu) && !gpuFailed;
  if (effectiveGpu) {
    const adapter = await probeWebGpuAdapter();
    if (!adapter) {
      effectiveGpu = false;
      post({
        type: "gpu-status",
        requestId,
        active: false,
        reason: "WebGPU adapter unavailable"
      });
    } else {
      watchGpuDeviceLoss(adapter, reason => {
        gpuFailed = true;
        currentGpu = false;
        post({ type: "gpu-status", requestId, active: false, reason });
      });
    }
  }

  const source = new Uint8Array(modelData);
  try {
    session = await createOrtSession(source, {
      gpu: effectiveGpu,
      preferredLayout: effectiveGpu ? gpuPreferredLayout : undefined,
      wasmExecutionMode: effectiveGpu ? undefined : wasmExecutionMode
    });
  } catch (gpuError) {
    if (!effectiveGpu) throw gpuError;
    postProgress(requestId, 0, "加载超分模型…", undefined, "fallback");
    session = await createOrtSession(source, {
      gpu: false,
      wasmExecutionMode
    });
    effectiveGpu = false;
    gpuFailed = true;
    gpuFailedModelId = modelId;
    post({ type: "gpu-status", requestId, active: false, reason: String(gpuError) });
  }

  currentSource = source;
  currentModelId = modelId;
  currentGpu = effectiveGpu;

  if (warmup && session) {
    try {
      const t = currentTileSize;
      await warmupOrtSession(session, {
        [session.inputNames[0]]: new ort.Tensor("float32", new Float32Array(3 * t * t), [
          1,
          3,
          t,
          t
        ])
      });
    } catch {
      /* warmup 失败不阻断 */
    }
  }

  post({ type: "model-loaded", requestId, modelId, gpu: currentGpu });
}

async function timedRun(
  inputName: string,
  tensor: ort.Tensor,
  onRun?: (ms: number) => void
) {
  const start = performance.now();
  const timeoutMs = currentGpu ? (gpuInferTimeoutMs ?? INFER_TIMEOUT_MS) : INFER_TIMEOUT_MS;
  try {
    return await withTimeout(session!.run({ [inputName]: tensor }), timeoutMs, "Inference");
  } finally {
    onRun?.(performance.now() - start);
  }
}

async function runWithFallback(
  requestId: string,
  inputName: string,
  outputName: string,
  tensor: ort.Tensor,
  refill: () => void,
  onRun?: (ms: number) => void
): Promise<Float32Array> {
  try {
    const results = await timedRun(inputName, tensor, onRun);
    return results[outputName].data as Float32Array;
  } catch (error) {
    if (abortRequested) throw new AbortError();
    if (!currentGpu || !currentSource) throw error;
    postProgress(requestId, 10, "GPU 失败，改用 CPU…", undefined, "fallback");
    await releaseOrtSession(session);
    session = await createOrtSession(currentSource, {
      gpu: false,
      wasmExecutionMode
    });
    currentGpu = false;
    gpuFailed = true;
    gpuFailedModelId = currentModelId;
    refill();
    const retry = await timedRun(inputName, tensor, onRun);
    return retry[outputName].data as Float32Array;
  }
}

function extractTile(
  imageData: ImageData,
  x0: number,
  y0: number,
  out: Float32Array,
  tileSize: number
) {
  const { data, width, height } = imageData;
  const plane = tileSize * tileSize;
  const inv = 1 / 255;
  if (x0 + tileSize <= width && y0 + tileSize <= height) {
    for (let ly = 0; ly < tileSize; ly++) {
      let si = ((y0 + ly) * width + x0) * 4;
      let di = ly * tileSize;
      const diEnd = di + tileSize;
      for (; di < diEnd; di++, si += 4) {
        out[di] = data[si] * inv;
        out[plane + di] = data[si + 1] * inv;
        out[2 * plane + di] = data[si + 2] * inv;
      }
    }
    return;
  }
  for (let ly = 0; ly < tileSize; ly++) {
    const sy = Math.min(height - 1, Math.max(0, y0 + ly));
    const rowBase = sy * width;
    const outRow = ly * tileSize;
    for (let lx = 0; lx < tileSize; lx++) {
      const sx = Math.min(width - 1, Math.max(0, x0 + lx));
      const si = (rowBase + sx) * 4;
      const di = outRow + lx;
      out[di] = data[si] * inv;
      out[plane + di] = data[si + 1] * inv;
      out[2 * plane + di] = data[si + 2] * inv;
    }
  }
}

function buildBlendWeights(blendScale: number, tileSize: number) {
  const ow = tileSize * blendScale;
  const overlap = TILE_OVERLAP * blendScale;
  const full = new Float32Array(ow).fill(1);
  const ramp = new Float32Array(ow);
  for (let o = 0; o < ow; o++) {
    ramp[o] = Math.min(1, o / overlap);
  }
  return { full, ramp };
}

function downsampleTile(src: Float32Array, ow: number, factor: number): Float32Array {
  const owT = ow / factor;
  const planeSrc = ow * ow;
  const planeDst = owT * owT;
  const dst = new Float32Array(3 * planeDst);
  const inv = 1 / (factor * factor);
  for (let y = 0; y < owT; y++) {
    const sy0 = y * factor;
    for (let x = 0; x < owT; x++) {
      const sx0 = x * factor;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < factor; dy++) {
        let si = (sy0 + dy) * ow + sx0;
        for (let dx = 0; dx < factor; dx++, si++) {
          r += src[si];
          g += src[planeSrc + si];
          b += src[2 * planeSrc + si];
        }
      }
      const di = y * owT + x;
      dst[di] = r * inv;
      dst[planeDst + di] = g * inv;
      dst[2 * planeDst + di] = b * inv;
    }
  }
  return dst;
}

function scaleAlpha(
  alpha: Uint8ClampedArray,
  srcW: number,
  srcH: number,
  dstW: number,
  dstH: number
): Uint8ClampedArray {
  if (srcW === dstW && srcH === dstH) return alpha;
  const source = new ImageData(srcW, srcH);
  for (let i = 0, p = 0; i < alpha.length; i++, p += 4) {
    source.data[p] = 255;
    source.data[p + 1] = 255;
    source.data[p + 2] = 255;
    source.data[p + 3] = alpha[i];
  }
  const srcCanvas = new OffscreenCanvas(srcW, srcH);
  srcCanvas.getContext("2d")!.putImageData(source, 0, 0);
  const dstCanvas = new OffscreenCanvas(dstW, dstH);
  const ctx = dstCanvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(srcCanvas, 0, 0, dstW, dstH);
  const scaled = ctx.getImageData(0, 0, dstW, dstH).data;
  const out = new Uint8ClampedArray(dstW * dstH);
  for (let i = 0, p = 3; i < out.length; i++, p += 4) out[i] = scaled[p];
  return out;
}

function blendTile(
  out: Uint8ClampedArray,
  tile: Float32Array,
  x0: number,
  y0: number,
  destW: number,
  destH: number,
  blendScale: number,
  ax: Float32Array,
  ay: Float32Array,
  alphaPlane: Uint8ClampedArray | null,
  tileSize: number
) {
  const ow = tileSize * blendScale;
  const plane = ow * ow;
  const baseX = x0 * blendScale;
  const baseY = y0 * blendScale;
  for (let oy = 0; oy < ow; oy++) {
    const gy = baseY + oy;
    if (gy >= destH) break;
    const aY = ay[oy];
    const tileRow = oy * ow;
    for (let ox = 0; ox < ow; ox++) {
      const gx = baseX + ox;
      if (gx >= destW) break;
      const ti = tileRow + ox;
      const r = tile[ti] * 255;
      const g = tile[plane + ti] * 255;
      const b = tile[2 * plane + ti] * 255;
      const di = (gy * destW + gx) * 4;
      const a = aY * ax[ox];
      if (a >= 1) {
        out[di] = r;
        out[di + 1] = g;
        out[di + 2] = b;
      } else {
        const inv = 1 - a;
        out[di] = out[di] * inv + r * a;
        out[di + 1] = out[di + 1] * inv + g * a;
        out[di + 2] = out[di + 2] * inv + b * a;
      }
      out[di + 3] = alphaPlane ? alphaPlane[gy * destW + gx] : 255;
    }
  }
}

async function processImage(req: Extract<RestoreWorkerRequest, { type: "process" }>): Promise<void> {
  const { requestId, imageData, width, height, scale } = req;
  const targetScale = req.targetScale ?? scale;
  let pending: Promise<Float32Array> | undefined;

  try {
    if (!session) throw new Error("restore_model_not_loaded");
    abortRequested = false;

    const rawFactor = scale / targetScale;
    const downsample = targetScale < scale && Number.isInteger(rawFactor);
    const blendScale = downsample ? targetScale : scale;
    const blendW = width * blendScale;
    const blendH = height * blendScale;
    const outW = width * targetScale;
    const outH = height * targetScale;
    assertOutputSize(blendW, blendH);
    if (outW !== blendW || outH !== blendH) assertOutputSize(outW, outH);

    postProgress(requestId, 5, "准备图像…");
    const outData = new Uint8ClampedArray(blendW * blendH * 4);
    const alphaPlane = req.alpha
      ? scaleAlpha(req.alpha, width, height, blendW, blendH)
      : null;

    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    const tileSize = currentTileSize;
    const tileStep = tileSize - TILE_OVERLAP;
    const tilesX = Math.max(1, Math.ceil((width - TILE_OVERLAP) / tileStep));
    const tilesY = Math.max(1, Math.ceil((height - TILE_OVERLAP) / tileStep));
    const tiles: Array<{ x0: number; y0: number; tx: number; ty: number }> = [];
    for (let ty = 0; ty < tilesY; ty++) {
      for (let tx = 0; tx < tilesX; tx++) {
        tiles.push({ x0: tx * tileStep, y0: ty * tileStep, tx, ty });
      }
    }
    const totalTiles = tiles.length;
    const buffers = [
      new Float32Array(3 * tileSize * tileSize),
      new Float32Array(3 * tileSize * tileSize)
    ];
    const weights = buildBlendWeights(blendScale, tileSize);

    let done = 0;
    let inferMs = 0;
    let cpuMs = 0;

    const startTile = (index: number, alreadyPacked = false): Promise<Float32Array> => {
      const buffer = buffers[index % 2];
      const { x0, y0 } = tiles[index];
      const refill = () => extractTile(imageData, x0, y0, buffer, tileSize);
      if (!alreadyPacked) refill();
      const tensor = new ort.Tensor("float32", buffer, [1, 3, tileSize, tileSize]);
      return runWithFallback(requestId, inputName, outputName, tensor, refill, ms => {
        inferMs += ms;
      });
    };

    const jobStart = performance.now();
    pending = startTile(0);

    for (let i = 0; i < totalTiles; i++) {
      const { x0, y0, tx, ty } = tiles[i];
      // 文案用百分比（面板也会按 tile 再算一遍，保持一致）
      const pct = Math.min(100, Math.round(((done + 1) / totalTiles) * 100));
      postProgress(
        requestId,
        10 + Math.round((done / totalTiles) * 70),
        `正在修复 ${pct}%`,
        { done, total: totalTiles }
      );

      const packStart = performance.now();
      if (i + 1 < totalTiles) {
        extractTile(imageData, tiles[i + 1].x0, tiles[i + 1].y0, buffers[(i + 1) % 2], tileSize);
      }
      cpuMs += performance.now() - packStart;

      const tileOut = await pending;
      if (abortRequested) throw new AbortError();

      const blendStart = performance.now();
      const tileData = downsample ? downsampleTile(tileOut, tileSize * scale, rawFactor) : tileOut;
      const ax = tx === 0 ? weights.full : weights.ramp;
      const ay = ty === 0 ? weights.full : weights.ramp;
      blendTile(
        outData,
        tileData,
        x0,
        y0,
        blendW,
        blendH,
        blendScale,
        ax,
        ay,
        alphaPlane,
        tileSize
      );
      cpuMs += performance.now() - blendStart;
      done++;

      if (i + 1 < totalTiles) {
        await yieldToEventLoop();
        if (abortRequested) throw new AbortError();
        pending = startTile(i + 1, true);
      }
    }

    const wallMs = performance.now() - jobStart;
    const stats: RestoreRunStats = {
      tiles: totalTiles,
      ep: currentGpu ? "webgpu" : "wasm",
      inferMs: inferMs | 0,
      cpuMs: cpuMs | 0,
      wallMs: wallMs | 0
    };
    console.log(
      `[restore-worker] tiles=${stats.tiles} ep=${stats.ep} inference=${stats.inferMs}ms cpu=${stats.cpuMs}ms wall=${stats.wallMs}ms`
    );

    if (abortRequested) throw new AbortError();
    postProgress(requestId, 85, "生成结果…");

    let resultCanvas: OffscreenCanvas = new OffscreenCanvas(blendW, blendH);
    resultCanvas.getContext("2d")!.putImageData(new ImageData(outData, blendW, blendH), 0, 0);
    if (outW !== blendW || outH !== blendH) {
      const scaledCanvas = new OffscreenCanvas(outW, outH);
      const scaledCtx = scaledCanvas.getContext("2d")!;
      scaledCtx.imageSmoothingEnabled = true;
      scaledCtx.imageSmoothingQuality = "high";
      scaledCtx.drawImage(resultCanvas, 0, 0, outW, outH);
      resultCanvas = scaledCanvas;
    }

    postProgress(requestId, 92, "编码…");
    const blob = await resultCanvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
    postProgress(requestId, 100, "完成");
    post({
      type: "complete",
      requestId,
      result: blob,
      width: outW,
      height: outH,
      stats
    });
  } catch (error) {
    pending?.catch(() => undefined);
    throw error;
  } finally {
    abortRequested = false;
  }
}

if (!isOrtPthreadWorker) {
  self.onmessage = async (e: MessageEvent<RestoreWorkerRequest>) => {
    const message = e.data;
    if (!message || typeof message !== "object") return;
    if (message.type === "abort") {
      abortRequested = true;
      if (message.requestId) post({ type: "aborted", requestId: message.requestId });
      return;
    }
    const { requestId } = message;
    try {
      abortRequested = false;
      if (message.type === "load-model") await loadModel(message);
      else if (message.type === "process") await processImage(message);
      else throw new Error("unknown_restore_message");
    } catch (error) {
      if (error instanceof AbortError || abortRequested) {
        post({ type: "aborted", requestId });
        return;
      }
      post({
        type: "error",
        requestId,
        message: error instanceof Error ? error.message : String(error)
      });
    }
  };
}
