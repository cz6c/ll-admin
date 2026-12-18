/**
 * 相册推理 Web Worker
 * 职责：阶段 A 承载 MI-GAN inpaint；阶段 B 在此追加 sr 分支（同一 session 槽位）
 * 适用：仅由 albumInferenceClient 创建；ORT pthread 子 worker 不安装路由
 */
import * as ort from "onnxruntime-web";
import { INPAINT_MODEL_ID, type WorkerEvent, type WorkerRequest } from "../restore/workerProtocol";
import { configureAlbumOrtEnv, createOrtSession, probeWebGpuAdapter, releaseOrtSession, warmupOrtSession, watchGpuDeviceLoss } from "./albumOrtEnv";

configureAlbumOrtEnv();

const INFER_TIMEOUT_MS = 300_000;

class AbortError extends Error {
  constructor() {
    super("Processing aborted");
    this.name = "AbortError";
  }
}

let session: ort.InferenceSession | null = null;
/** 当前 session 所属分支：inpaint / 未来 sr */
let sessionKind: "inpaint" | "sr" | null = null;
let currentGpu = false;
let currentSource: ArrayBuffer | Uint8Array | null = null;
let abortRequested = false;
let gpuFailed = false;

const workerScope = self as unknown as { name?: string };
// ORT 多线程时会派生 em-pthread*；那些实例必须保留自身 handshake，不能抢 onmessage
const isOrtPthreadWorker = workerScope.name?.startsWith("em-pthread") ?? false;

function post(event: WorkerEvent, transfer?: Transferable[]): void {
  // DOM lib 下 self 像 Window，Transferable 重载对不齐；用显式签名投递
  const postMessage = self.postMessage.bind(self) as (message: WorkerEvent, transfer?: Transferable[]) => void;
  if (transfer?.length) {
    postMessage(event, transfer);
  } else {
    postMessage(event);
  }
}

function postProgress(requestId: string, progress: number, status: string, stage?: "session" | "fallback"): void {
  post({ type: "progress", requestId, progress, status, stage });
}

function postGpuStatus(requestId: string, active: boolean, reason?: string): void {
  post({ type: "gpu-status", requestId, active, reason });
}

async function releaseCurrentSession(): Promise<void> {
  await releaseOrtSession(session);
  session = null;
  sessionKind = null;
  currentSource = null;
  currentGpu = false;
}

async function loadInpaintModel(requestId: string, modelData: ArrayBuffer, gpu = true): Promise<void> {
  abortRequested = false;
  postProgress(requestId, 0, "加载擦除模型…", "session");

  // 换分支或重载：先释放（与阶段 B sr 共用单 session 槽）
  if (session && sessionKind !== "inpaint") {
    await releaseCurrentSession();
  }

  if (session && sessionKind === "inpaint") {
    post({
      type: "model-loaded",
      requestId,
      modelId: INPAINT_MODEL_ID,
      gpu: currentGpu
    });
    return;
  }

  let effectiveGpu = Boolean(gpu) && !gpuFailed;
  if (effectiveGpu) {
    const adapter = await probeWebGpuAdapter();
    if (!adapter) {
      effectiveGpu = false;
      postGpuStatus(requestId, false, "WebGPU needs a secure context (localhost or HTTPS)");
    } else {
      watchGpuDeviceLoss(adapter, reason => {
        gpuFailed = true;
        currentGpu = false;
        postGpuStatus(requestId, false, reason);
      });
    }
  }

  const source = new Uint8Array(modelData);
  try {
    session = await createOrtSession(source, { gpu: effectiveGpu });
  } catch (gpuError) {
    if (!effectiveGpu) throw gpuError;
    postProgress(requestId, 0, "加载擦除模型…", "fallback");
    session = await createOrtSession(source, { gpu: false });
    effectiveGpu = false;
    gpuFailed = true;
    postGpuStatus(requestId, false, String(gpuError));
  }

  currentSource = source;
  currentGpu = effectiveGpu;
  sessionKind = "inpaint";

  try {
    const w = 64;
    const h = 64;
    await warmupOrtSession(session, {
      image: new ort.Tensor("uint8", new Uint8Array(3 * w * h), [1, 3, h, w]),
      mask: new ort.Tensor("uint8", new Uint8Array(w * h).fill(255), [1, 1, h, w])
    });
  } catch {
    /* warmup 失败不阻断：部分图 EP 对 dummy shape 敏感 */
  }

  post({
    type: "model-loaded",
    requestId,
    modelId: INPAINT_MODEL_ID,
    gpu: currentGpu
  });
}

function imageDataToRgbChw(image: ImageData): Uint8Array {
  const { data, width, height } = image;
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

/** mask ImageData：R 通道为极性（0=洞 / 255=保留），与主线程 hostBrushToMaskChw 一致 */
function imageDataToMaskChw(mask: ImageData): Uint8Array {
  const { data, width, height } = mask;
  const out = new Uint8Array(width * height);
  for (let i = 0; i < out.length; i++) {
    out[i] = data[i * 4];
  }
  return out;
}

function clampByte(n: number): number {
  if (n > 255) return 255;
  if (n < 0) return 0;
  return n | 0;
}

async function chwUint8ToJpegBlob(chw: Uint8Array, width: number, height: number): Promise<Blob> {
  const size = width * height;
  const rgba = new Uint8ClampedArray(size * 4);
  for (let i = 0; i < size; i++) {
    const p = i * 4;
    rgba[p] = clampByte(chw[i]);
    rgba[p + 1] = clampByte(chw[size + i]);
    rgba[p + 2] = clampByte(chw[2 * size + i]);
    rgba[p + 3] = 255;
  }
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("migan_canvas_unavailable");
  ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  return canvas.convertToBlob({ type: "image/jpeg", quality: 0.92 });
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

/**
 * GPU 推理失败或超时后重建 WASM session 再跑一次
 * ORT 的 ['webgpu','wasm'] 只在 create 时降级，运行中丢设备不会自动切
 */
async function runWithFallback(requestId: string, feeds: Record<string, ort.Tensor>): Promise<ort.InferenceSession.OnnxValueMapType> {
  if (!session) throw new Error("migan_session_missing");
  const runOnce = () => withTimeout(session!.run(feeds), INFER_TIMEOUT_MS, "Inference");
  try {
    return await runOnce();
  } catch (error) {
    if (abortRequested) throw new AbortError();
    if (!currentGpu || !currentSource) throw error;
    postProgress(requestId, 10, "GPU 失败，改用 CPU…", "fallback");
    await releaseOrtSession(session);
    session = await createOrtSession(currentSource, { gpu: false });
    currentGpu = false;
    gpuFailed = true;
    sessionKind = "inpaint";
    return runOnce();
  }
}

async function processInpaint(requestId: string, image: ImageData, mask: ImageData): Promise<void> {
  if (!session || sessionKind !== "inpaint") {
    throw new Error("migan_model_not_loaded");
  }
  if (abortRequested) throw new AbortError();

  const width = image.width;
  const height = image.height;
  if (!width || !height || mask.width !== width || mask.height !== height) {
    throw new Error("migan_invalid_image");
  }

  postProgress(requestId, 20, "准备图像…");
  const imageChw = imageDataToRgbChw(image);
  const maskChw = imageDataToMaskChw(mask);
  const feeds: Record<string, ort.Tensor> = {
    image: new ort.Tensor("uint8", imageChw, [1, 3, height, width]),
    mask: new ort.Tensor("uint8", maskChw, [1, 1, height, width])
  };

  postProgress(requestId, 40, "正在擦除…");
  if (abortRequested) throw new AbortError();
  const results = await runWithFallback(requestId, feeds);
  if (abortRequested) throw new AbortError();

  const out = results.result ?? results[session.outputNames[0]];
  if (!out?.data) throw new Error("migan_empty_output");

  postProgress(requestId, 85, "生成结果…");
  const blob = await chwUint8ToJpegBlob(out.data as Uint8Array, width, height);
  postProgress(requestId, 100, "完成");
  post({ type: "complete", requestId, result: blob });
}

if (!isOrtPthreadWorker) {
  self.onmessage = async (e: MessageEvent<WorkerRequest>) => {
    const message = e.data;
    if (!message || typeof message !== "object") return;

    if (message.type === "abort") {
      abortRequested = true;
      if (message.requestId) {
        post({ type: "aborted", requestId: message.requestId });
      }
      return;
    }

    const { requestId } = message;
    try {
      abortRequested = false;
      switch (message.type) {
        case "inpaint-load":
          await loadInpaintModel(requestId, message.modelData, message.gpu ?? true);
          break;
        case "inpaint-process":
          await processInpaint(requestId, message.image, message.mask);
          break;
        default:
          throw new Error(`unknown_worker_message`);
      }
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
