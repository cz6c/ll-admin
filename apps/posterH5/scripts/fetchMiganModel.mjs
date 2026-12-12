/**
 * 下载 MI-GAN ONNX 到 public/models（不进 git）
 * 默认源：HuggingFace andraniksargsyan/migan · migan_pipeline_v2.onnx
 */
import { createWriteStream, existsSync, mkdirSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { pipeline } from "node:stream/promises"

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = join(__dirname, "../public/models")
const outFile = join(outDir, "migan-pipeline-v2.onnx")

const REL = "andraniksargsyan/migan/resolve/main/migan_pipeline_v2.onnx"
const CANDIDATES = [
  process.env.MIGAN_MODEL_URL,
  // 国内常用镜像优先，再回落官方
  `https://hf-mirror.com/${REL}`,
  `https://huggingface.co/${REL}`
].filter(Boolean)

async function download(url) {
  console.log(`Fetching ${url}`)
  const res = await fetch(url, { redirect: "follow" })
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} from ${url}`)
  }
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true })
  const { Readable } = await import("node:stream")
  await pipeline(Readable.fromWeb(res.body), createWriteStream(outFile))
  const { statSync } = await import("node:fs")
  const size = statSync(outFile).size
  // 官方约 28079181；过小多半是 HTML/镜像错误页
  if (size < 20_000_000) {
    throw new Error(`downloaded file too small: ${size} bytes from ${url}`)
  }
  console.log(`Saved ${outFile} (${size} bytes)`)
}

let lastError
for (const url of CANDIDATES) {
  try {
    await download(url)
    process.exit(0)
  } catch (error) {
    lastError = error
    console.warn(`失败: ${url}`)
  }
}
console.error(lastError)
console.error("\n下载失败：请检查网络，或手动将 migan_pipeline_v2.onnx 放到 public/models/")
process.exit(1)
