/**
 * 海报设计稿业务
 * 职责：当前用户 CRUD；软删；列表不含大 JSON
 */
import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { DelFlagEnum } from "@/common/enum/dict";
import { ResultData } from "@/common/utils/result";
import { PosterDesignDetailDto, PosterDesignListItemDto, UpsertPosterDesignDto } from "./dto/posterDesign.dto";
import { PosterDesignEntity } from "./entities/posterDesign.entity";

@Injectable()
export class PosterDesignService {
  constructor(
    @InjectRepository(PosterDesignEntity)
    private readonly designRepo: Repository<PosterDesignEntity>
  ) {}

  /** 当前用户设计列表（按更新时间倒序） */
  async list(userId: number) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    const rows = await this.designRepo.find({
      where: { userId, delFlag: DelFlagEnum.NORMAL },
      order: { updateTime: "DESC" },
      select: ["designId", "title", "coverData", "updateTime"]
    });
    return ResultData.ok(rows.map(row => this.toListItem(row)));
  }

  /** 详情：含 canvasJson；仅本人 */
  async detail(userId: number, designId: number) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    if (!Number.isInteger(designId) || designId <= 0) {
      return ResultData.fail(400, "设计稿ID不合法");
    }
    const row = await this.designRepo.findOne({
      where: { designId, userId, delFlag: DelFlagEnum.NORMAL }
    });
    if (!row) {
      return ResultData.fail(404, "设计稿不存在");
    }
    return ResultData.ok(this.toDetail(row));
  }

  /** 新建或更新本人设计稿 */
  async upsert(userId: number, dto: UpsertPosterDesignDto) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    const title = String(dto.title || "").trim() || "未命名设计";
    const canvasJson = String(dto.canvasJson || "").trim();
    if (!canvasJson) {
      return ResultData.fail(400, "画布内容不能为空");
    }
    // 粗检 JSON，避免明显脏数据入库
    try {
      JSON.parse(canvasJson);
    } catch {
      return ResultData.fail(400, "画布 JSON 无效");
    }
    const coverData = dto.coverData?.trim() ? dto.coverData.trim() : null;

    if (dto.designId) {
      const existed = await this.designRepo.findOne({
        where: { designId: dto.designId, userId, delFlag: DelFlagEnum.NORMAL }
      });
      if (!existed) {
        return ResultData.fail(404, "设计稿不存在");
      }
      existed.title = title;
      existed.canvasJson = canvasJson;
      existed.coverData = coverData;
      existed.updateBy = userId;
      const saved = await this.designRepo.save(existed);
      return ResultData.ok(this.toDetail(saved), "保存成功");
    }

    const created = this.designRepo.create({
      userId,
      title,
      canvasJson,
      coverData,
      createBy: userId,
      updateBy: userId
    });
    const saved = await this.designRepo.save(created);
    return ResultData.ok(this.toDetail(saved), "保存成功");
  }

  /** 软删本人设计稿 */
  async remove(userId: number, designId: number) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    if (!Number.isInteger(designId) || designId <= 0) {
      return ResultData.fail(400, "设计稿ID不合法");
    }
    const row = await this.designRepo.findOne({
      where: { designId, userId, delFlag: DelFlagEnum.NORMAL }
    });
    if (!row) {
      return ResultData.fail(404, "设计稿不存在");
    }
    await this.designRepo.update({ designId: row.designId }, { delFlag: DelFlagEnum.DELETE, updateBy: userId });
    return ResultData.ok(null, "已删除");
  }

  private toListItem(row: PosterDesignEntity): PosterDesignListItemDto {
    return {
      designId: row.designId,
      title: row.title,
      coverData: row.coverData,
      updateTime: row.updateTime
    };
  }

  private toDetail(row: PosterDesignEntity): PosterDesignDetailDto {
    return {
      ...this.toListItem(row),
      canvasJson: row.canvasJson
    };
  }
}
