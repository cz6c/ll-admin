/**
 * 高清修复模型下载
 * 职责：主源 + fallback；进度；写入 IDB
 */
import { getCachedModel, putCachedModel } from "./modelCache";
import { getRestoreModel, type RestoreModelEntry } from "./models";

const MIN_ONNX_BYTES = 1_000_000;

export type DownloadModelOptions = {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
};

export type EnsureModelResult = {
  buffer: ArrayBuffer;
  /** idb = 本地缓存；network = 本次下载 */
  source: "idb" | "network";
  modelId: string;
};

/**
 * 获取模型字节：缓存优先，否则下载并缓存
 * @note 断网时仅当 IDB 已有该 id 才能成功（B1 验收）
 */
export async function ensureRestoreModelBuffer(
  modelId?: string,
  options?: DownloadModelOptions
): Promise<EnsureModelResult> {
  const model = getRestoreModel(modelId);
  const cached = await getCachedModel(model.id);
  if (cached && cached.byteLength >= MIN_ONNX_BYTES) {
    options?.onProgress?.(100);
    console.info(`[restore-model] cache hit id=${model.id} bytes=${cached.byteLength}`);
    return { buffer: cached, source: "idb", modelId: model.id };
  }
  const buffer = await downloadRestoreModel(model, options);
  try {
    await putCachedModel(model.id, buffer.slice(0));
  } catch {
    /* 隐私模式等忽略 */
  }
  console.info(`[restore-model] downloaded id=${model.id} bytes=${buffer.byteLength}`);
  return { buffer, source: "network", modelId: model.id };
}

async function downloadRestoreModel(
  model: RestoreModelEntry,
  options?: DownloadModelOptions
): Promise<ArrayBuffer> {
  const urls = [model.url, ...(model.fallbackUrls || [])];
  let lastError: unknown;
  for (const url of urls) {
    try {
      const buffer = await fetchBinary(url, options);
      assertOnnxBuffer(buffer);
      options?.onProgress?.(100);
      return buffer;
    } catch (e) {
      lastError = e;
      if (options?.signal?.aborted) throw e;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("restore_model_download_failed");
}

async function fetchBinary(url: string, options?: DownloadModelOptions): Promise<ArrayBuffer> {
  const response = await fetch(url, { signal: options?.signal });
  if (!response.ok) throw new Error(`restore_model_http:${response.status}`);
  const contentType = (response.headers.get("content-type") || "").toLowerCase();
  if (contentType.includes("text/html")) throw new Error("restore_model_html_fallback");
  const total = Number(response.headers.get("content-length") || 0);
  if (!response.body || !total) return response.arrayBuffer();

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.length;
      options?.onProgress?.(Math.min(99, Math.round((received / total) * 100)));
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

function assertOnnxBuffer(buffer: ArrayBuffer) {
  if (buffer.byteLength < MIN_ONNX_BYTES) {
    throw new Error(`restore_model_too_small:${buffer.byteLength}`);
  }
  const head = new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength));
  if (head[0] === 0x3c) throw new Error("restore_model_html_fallback");
}
