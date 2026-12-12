import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { IsInt, IsOptional, IsString, Length, MaxLength, Min } from "class-validator";

/** 设计稿列表项（不含完整 canvasJson，减轻列表体积） */
export class PosterDesignListItemDto {
  @ApiProperty({ description: "设计稿ID" })
  designId: number;

  @ApiProperty({ description: "设计标题" })
  title: string;

  @ApiPropertyOptional({ description: "封面缩略图 data URL" })
  coverData?: string | null;

  @ApiProperty({ description: "更新时间" })
  updateTime: Date;
}

/** 设计稿详情（含画布 JSON） */
export class PosterDesignDetailDto extends PosterDesignListItemDto {
  @ApiProperty({ description: "画布 Fabric JSON" })
  canvasJson: string;
}

/**
 * 新增或更新设计稿
 * @note designId 有值则更新本人记录；无则新建
 */
export class UpsertPosterDesignDto {
  @ApiPropertyOptional({ description: "设计稿ID；更新时必填" })
  @IsOptional()
  @IsInt()
  @Min(1)
  designId?: number;

  @ApiProperty({ description: "设计标题", maxLength: 100 })
  @IsString()
  @Length(1, 100)
  title: string;

  @ApiProperty({ description: "画布 Fabric JSON" })
  @IsString()
  @Length(2, 5_000_000)
  canvasJson: string;

  @ApiPropertyOptional({ description: "封面缩略图 data URL" })
  @IsOptional()
  @IsString()
  @MaxLength(800_000)
  coverData?: string;
}
