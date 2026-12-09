/**
 * 海报智能提取编排
 * 流程：VLM 抽字取框 → 返回可编辑文字层（擦除改由 H5 端 MI-GAN）
 * why：服务端邻域填充在复杂底图上糊成色块；2C2G 不跑生成式擦除
 */
import { Injectable } from "@nestjs/common";
import { ResultData } from "@/common/utils/result";
import { VlmService } from "@/plugins/vlm/vlm.service";

// CommonJS：与仓库其它图像路径一致，避免 sharp ESM 坑
// eslint-disable-next-line @typescript-eslint/no-require-imports
const sharp = require("sharp");

export interface PosterExtractTextItem {
  id: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
  fontSize?: number;
}

/** 仅抽字；底图擦除由客户端完成 */
export interface PosterExtractResult {
  width: number;
  height: number;
  texts: PosterExtractTextItem[];
}

@Injectable()
export class PosterEditService {
  constructor(private readonly vlmService: VlmService) {}

  /**
   * 上传海报图 → VLM 提取文字框（不擦除）
   */
  async extractText(file: Express.Multer.File) {
    if (!file?.buffer?.length) {
      return ResultData.fail(400, "请上传图片");
    }

    try {
      const mimeType = file.mimetype || "image/jpeg";
      const meta = await sharp(file.buffer, { failOn: "none" }).rotate().metadata();
      const width = meta.width || 0;
      const height = meta.height || 0;
      if (!width || !height) {
        return ResultData.fail(400, "无法读取图片尺寸");
      }

      const vlm = await this.vlmService.extractPosterTexts(file.buffer, mimeType, { width, height });
      if (!vlm.texts.length) {
        return ResultData.fail(400, "未识别到文字");
      }

      const texts: PosterExtractTextItem[] = vlm.texts.map((item, index) => ({
        id: `t${index + 1}`,
        text: item.text,
        x: item.x,
        y: item.y,
        width: item.width,
        height: item.height,
        color: item.color,
        fontSize: item.fontSize || Math.max(12, Math.round(item.height * 0.85))
      }));

      const payload: PosterExtractResult = { width, height, texts };
      return ResultData.ok(payload);
    } catch (error: unknown) {
      return this.mapExtractError(error);
    }
  }

  /** 将 VLM 异常映射为前端可读文案 */
  private mapExtractError(error: unknown) {
    const err = error as { message?: string };
    const raw = err?.message || "提取失败";

    if (raw === "vlm_not_configured") {
      return ResultData.fail(503, "VLM 未配置，请检查服务端 aliyun.vlm / zhipu.vlm");
    }
    if (raw === "vlm_timeout") {
      return ResultData.fail(504, "视觉模型超时，请稍后重试");
    }
    if (raw === "vlm_empty" || raw === "vlm_parse_error") {
      return ResultData.fail(400, "未识别到可用文字，请换一张更清晰的海报");
    }
    if (/AllocationQuota\.FreeTierOnly|FreeTierOnly|insufficient|quota|余额|额度/i.test(raw)) {
      return ResultData.fail(402, "视觉模型额度不足或已用尽，请检查百炼/智谱密钥后重试");
    }
    if (/^vlm_remote_|^vlm_error/.test(raw)) {
      return ResultData.fail(500, `视觉模型调用失败：${raw.replace(/^vlm_(remote_|error:?)/, "")}`);
    }
    if (raw === "invalid_image_size") {
      return ResultData.fail(400, "无法读取图片尺寸");
    }
    return ResultData.fail(500, raw);
  }
}
