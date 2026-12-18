/**
 * 相册 MI-GAN ONNX 模型加载
 * 职责：解析 URL、校验体积、Cache Storage 缓存
 * @note 优先 VITE_MIGAN_MODEL_URL / 本地 public；缺省走 HuggingFace 镜像（CS 首次下载约 28MB）
 * @note 阶段 A：返回的 ArrayBuffer 由调用方 transfer 给 Worker；ORT wasm 路径在 albumOrtEnv（本地打包，非 CDN）
 */

const CACHE_NAME = "album-migan-v1";
const CACHE_KEY = "migan-pipeline-v2";
const MIN_MODEL_BYTES = 20_000_000;

/** 官方权重直链候选（体积约 28079181） */
const REMOTE_FALLBACKS = [
  "https://hf-mirror.com/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx",
  "https://huggingface.co/andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx"
];

/**
 * 解析模型 URL 列表：配置 → 本地相对路径 → 远程兜底
 */
export function resolveMiganModelCandidates(): string[] {
  const configured = String(import.meta.env.VITE_MIGAN_MODEL_URL || "").trim();
  if (configured) return [configured];
  const base = import.meta.env.BASE_URL || "./";
  const normalized = base.endsWith("/") ? base : `${base}/`;
  return [`${normalized}models/migan-pipeline-v2.onnx`, ...REMOTE_FALLBACKS];
}

/**
 * 加载模型 ArrayBuffer
 */
export async function loadMiganModelBuffer(onProgress?: (percent: number) => void): Promise<ArrayBuffer> {
  if ("caches" in globalThis) {
    const cache = await caches.open(CACHE_NAME);
    const hit = await cache.match(CACHE_KEY);
    if (hit) {
      const cached = await hit.arrayBuffer();
      try {
        assertValidOnnxBuffer(cached);
        onProgress?.(100);
        return cached;
      } catch {
        await cache.delete(CACHE_KEY);
      }
    }
  }

  let lastError: unknown;
  for (const url of resolveMiganModelCandidates()) {
    try {
      const buffer = await fetchModel(url, onProgress);
      assertValidOnnxBuffer(buffer);
      await putCache(buffer);
      onProgress?.(100);
      return buffer;
    } catch (e) {
      lastError = e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("migan_model_missing");
}

async function fetchModel(url: string, onProgress?: (percent: number) => void): Promise<ArrayBuffer> {
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`migan_model_missing:${response.status}`);
  }
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/html")) {
    throw new Error("migan_model_html_fallback");
  }
  const total = Number(response.headers.get("content-length") || 0);
  if (!response.body || !total) {
    return response.arrayBuffer();
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      onProgress?.(Math.min(99, Math.round((received / total) * 100)));
    }
  }
  const merged = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged.buffer;
}

function assertValidOnnxBuffer(buffer: ArrayBuffer) {
  if (buffer.byteLength < MIN_MODEL_BYTES) {
    throw new Error(`migan_model_too_small:${buffer.byteLength}`);
  }
  const head = new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength));
  if (head[0] === 0x3c) {
    throw new Error("migan_model_html_fallback");
  }
}

async function putCache(buffer: ArrayBuffer) {
  if (!("caches" in globalThis)) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(CACHE_KEY, new Response(buffer.slice(0)));
  } catch {
    /* 隐私模式等忽略 */
  }
}
