/**
 * MI-GAN ONNX 模型加载与缓存
 * 职责：从自托管路径拉取模型，缓存到 Cache Storage，避免重复下载
 * 适用：posterH5 客户端擦除；不引入第三方 GPL 源码
 */

/** 默认走本包 public/models；可用 VITE_MIGAN_MODEL_URL 覆盖 */
const DEFAULT_MODEL_PATH = "models/migan-pipeline-v2.onnx"
const CACHE_NAME = "poster-migan-v1"
const CACHE_KEY = "migan-pipeline-v2"

/**
 * 解析模型 URL（相对 base 或绝对地址）
 */
export function resolveMiganModelUrl(): string {
  const configured = String(import.meta.env.VITE_MIGAN_MODEL_URL || "").trim()
  if (configured) return configured
  const base = import.meta.env.BASE_URL || "./"
  const normalized = base.endsWith("/") ? base : `${base}/`
  return `${normalized}${DEFAULT_MODEL_PATH}`
}

/**
 * 加载模型 ArrayBuffer；优先 Cache Storage
 * @throws 网络失败或文件缺失时抛错，由调用方提示用户先拉取模型
 */
export async function loadMiganModelBuffer(
  onProgress?: (percent: number) => void
): Promise<ArrayBuffer> {
  const url = resolveMiganModelUrl()
  if ("caches" in globalThis) {
    const cache = await caches.open(CACHE_NAME)
    const hit = await cache.match(CACHE_KEY)
    if (hit) {
      onProgress?.(100)
      return hit.arrayBuffer()
    }
  }

  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(
      `migan_model_missing:${response.status}（请将模型放到 public/models 或配置 VITE_MIGAN_MODEL_URL）`
    )
  }

  const total = Number(response.headers.get("content-length") || 0)
  if (!response.body || !total) {
    const buffer = await response.arrayBuffer()
    await putCache(buffer)
    onProgress?.(100)
    return buffer
  }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let received = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      chunks.push(value)
      received += value.length
      onProgress?.(Math.min(99, Math.round((received / total) * 100)))
    }
  }

  const merged = new Uint8Array(received)
  let offset = 0
  for (const chunk of chunks) {
    merged.set(chunk, offset)
    offset += chunk.length
  }
  const buffer = merged.buffer
  await putCache(buffer)
  onProgress?.(100)
  return buffer
}

async function putCache(buffer: ArrayBuffer) {
  if (!("caches" in globalThis)) return
  try {
    const cache = await caches.open(CACHE_NAME)
    await cache.put(CACHE_KEY, new Response(buffer.slice(0)))
  } catch {
    // 隐私模式等写失败不影响本次推理
  }
}
