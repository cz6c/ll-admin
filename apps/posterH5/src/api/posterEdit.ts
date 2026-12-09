/**
 * 海报编辑相关 API
 * 职责：服务端 VLM 抽字；底图擦除在 H5 端 MI-GAN 完成
 */
import http from "@/utils/http"

/** 提取出的可编辑文字层 */
export interface ExtractedTextLayer {
  id: string
  text: string
  x: number
  y: number
  width: number
  height: number
  color?: string
  fontSize?: number
}

/** 智能提取成功载荷（不含擦除底图） */
export interface ExtractTextResult {
  width: number
  height: number
  texts: ExtractedTextLayer[]
}

/**
 * 上传当前海报源图，仅提取文字框
 * @note 调用方需本地 inpaint 后再全量替换画布
 */
export async function extractPosterText(file: Blob): Promise<ExtractTextResult> {
  const form = new FormData()
  const name = file instanceof File && file.name ? file.name : "poster.png"
  form.append("file", file, name)
  const { data } = await http.post<{ code: number; msg?: string; data: ExtractTextResult }>(
    "/posterEdit/extractText",
    form
  )
  const payload = data?.data
  if (!payload?.width || !payload?.height || !Array.isArray(payload.texts)) {
    throw new Error(data?.msg || "提取结果无效")
  }
  return payload
}
