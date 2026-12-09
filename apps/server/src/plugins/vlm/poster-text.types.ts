/**
 * 海报文字 VLM 抽取结果（plugins）
 * 适用：posterEdit 智能提取；坐标为原图像素
 */
import type { VlmProviderMeta } from "./vlm-provider.interface";

/** 单段可编辑文字 */
export interface PosterVlmTextItem {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  fontSize?: number;
}

/** VLM 海报抽字原始结果 */
export interface PosterVlmExtractResult {
  texts: PosterVlmTextItem[];
  raw: unknown;
  meta?: VlmProviderMeta;
}
