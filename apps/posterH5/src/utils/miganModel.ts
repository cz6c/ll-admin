/**
 * MI-GAN ONNX 模型加载与缓存
 * 职责：从自托管路径拉取模型，校验后再写入 Cache Storage
 * 适用：posterH5 客户端擦除；不引入第三方 GPL 源码
 *
 * @note onnx 被 gitignore，CI 须在 build 前 fetch:migan；缺文件时 nginx 常回落 index.html，
 *       会导致 ORT「protobuf parsing failed」——故必须校验体积与非 HTML
 */

/** 默认走本包 public/models；可用 VITE_MIGAN_MODEL_URL 覆盖 */
const DEFAULT_MODEL_PATH = "models/migan-pipeline-v2.onnx"
/** 升版本可作废曾缓存的 HTML/残缺文件 */
const CACHE_NAME = "poster-migan-v2"
const CACHE_KEY = "migan-pipeline-v2"
/** 官方 migan_pipeline_v2.onnx ≈ 28MB；低于此阈值视为假文件 */
const MIN_MODEL_BYTES = 20_000_000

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
 * 加载模型 ArrayBuffer；优先 Cache Storage（仅接受已校验缓冲）
 * @throws 网络失败、回落 HTML、文件过小时抛错
 */
export async function loadMiganModelBuffer(
  onProgress?: (percent: number) => void
): Promise<ArrayBuffer> {
  const url = resolveMiganModelUrl()
  if ("caches" in globalThis) {
    const cache = await caches.open(CACHE_NAME)
    const hit = await cache.match(CACHE_KEY)
    if (hit) {
      const cached = await hit.arrayBuffer()
      try {
        assertValidOnnxBuffer(cached)
        onProgress?.(100)
        return cached
      } catch {
        await cache.delete(CACHE_KEY)
      }
    }
  }

  const response = await fetch(url)
  if (!response.ok) {
    throw new Error(
      `migan_model_missing:${response.status}（请将模型放到 public/models 或配置 VITE_MIGAN_MODEL_URL）`
    )
  }

  const contentType = (response.headers.get("content-type") || "").toLowerCase()
  if (contentType.includes("text/html")) {
    throw new Error("migan_model_html_fallback")
  }

  const total = Number(response.headers.get("content-length") || 0)
  let buffer: ArrayBuffer

  if (!response.body || !total) {
    buffer = await response.arrayBuffer()
  } else {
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
    buffer = merged.buffer
  }

  assertValidOnnxBuffer(buffer)
  await putCache(buffer)
  onProgress?.(100)
  return buffer
}

/** 拒绝 HTML 回落 / 截断下载，避免 ORT protobuf 报错难排查 */
function assertValidOnnxBuffer(buffer: ArrayBuffer) {
  if (buffer.byteLength < MIN_MODEL_BYTES) {
    throw new Error(`migan_model_too_small:${buffer.byteLength}`)
  }
  const head = new Uint8Array(buffer, 0, Math.min(64, buffer.byteLength))
  // 常见 nginx try_files 把 404 指到 index.html
  if (head[0] === 0x3c /* < */) {
    throw new Error("migan_model_html_fallback")
  }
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
