/**
 * VLM 能力门面（plugins）
 * 职责：调用 Qwen VLM 抽取工资条结构化明细 / 海报文字块
 * 适用：业务侧 VLM 策略；aliyun.vlm.models 优先，zhipu.vlm 作免费视觉兜底
 */
import { Injectable } from "@nestjs/common";
import { QwenVlmProvider } from "./qwen-vlm.provider";
import type { PosterVlmExtractResult } from "./poster-text.types";
import type { VlmProviderExtractResult, VlmProviderName } from "./vlm-provider.interface";

/** VLM 抽取结果（门面层，可扩展 fallback 字段） */
export interface VlmExtractResult extends VlmProviderExtractResult {
  provider: VlmProviderName;
}

/** 海报抽字门面结果 */
export interface VlmPosterExtractResult extends PosterVlmExtractResult {
  provider: VlmProviderName;
}

@Injectable()
export class VlmService {
  constructor(private readonly qwenVlmProvider: QwenVlmProvider) {}

  /** 结构化抽取工资条；当前仅 DashScope / Qwen VL 链 */
  async extractSalarySlip(buffer: Buffer, mimeType = "image/jpeg"): Promise<VlmExtractResult> {
    const result = await this.qwenVlmProvider.extractSalarySlip(buffer, mimeType);
    return { ...result, provider: "qwen" };
  }

  /**
   * 海报文字块抽取（文案 + 像素框）
   * @param imageSize 原图像素尺寸，约束 box 落在图内
   */
  async extractPosterTexts(
    buffer: Buffer,
    mimeType = "image/jpeg",
    imageSize: { width: number; height: number }
  ): Promise<VlmPosterExtractResult> {
    const result = await this.qwenVlmProvider.extractPosterTexts(buffer, mimeType, imageSize);
    return { ...result, provider: "qwen" };
  }
}
