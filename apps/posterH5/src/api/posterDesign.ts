/**
 * 海报设计稿 API
 * 职责：列表 / 详情 / 保存 / 删除
 */
import http from "@/utils/http"

interface ApiOk<T> {
  code: number
  msg?: string
  data: T
}

export interface PosterDesignListItem {
  designId: number
  title: string
  coverData?: string | null
  updateTime: string
}

export interface PosterDesignDetail extends PosterDesignListItem {
  canvasJson: string
}

export async function listPosterDesigns(): Promise<PosterDesignListItem[]> {
  const { data } = await http.get<ApiOk<PosterDesignListItem[]>>("/posterDesign/list")
  return Array.isArray(data?.data) ? data.data : []
}

export async function getPosterDesign(designId: number): Promise<PosterDesignDetail> {
  const { data } = await http.get<ApiOk<PosterDesignDetail>>(`/posterDesign/detail/${designId}`)
  if (!data?.data?.designId) {
    throw new Error(data?.msg || "设计稿不存在")
  }
  return data.data
}

export async function upsertPosterDesign(body: {
  designId?: number
  title: string
  canvasJson: string
  coverData?: string
}): Promise<PosterDesignDetail> {
  const { data } = await http.post<ApiOk<PosterDesignDetail>>("/posterDesign/upsert", body)
  if (!data?.data?.designId) {
    throw new Error(data?.msg || "保存失败")
  }
  return data.data
}

export async function deletePosterDesign(designId: number): Promise<void> {
  await http.post<ApiOk<unknown>>(`/posterDesign/delete/${designId}`)
}
