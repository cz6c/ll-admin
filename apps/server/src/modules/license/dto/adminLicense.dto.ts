import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import { IsEnum, IsInt, IsOptional, IsString, Max, MaxLength, Min } from "class-validator";
import { PagingDto } from "@/common/dto/index";
import { LicenseCodeStatus, LicenseCodeTier } from "../entities/licenseCode.entity";

/** 后台激活码列表查询 */
export class ListLicenseDto extends PagingDto {
  @ApiPropertyOptional({ description: "激活码（模糊）" })
  @IsOptional()
  @IsString()
  @MaxLength(64)
  code?: string;

  @ApiPropertyOptional({ description: "状态", enum: LicenseCodeStatus })
  @IsOptional()
  @IsEnum(LicenseCodeStatus)
  licenseStatus?: LicenseCodeStatus;

  @ApiPropertyOptional({ description: "备注（模糊）" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;

  @ApiPropertyOptional({ description: "功能档位", enum: LicenseCodeTier })
  @IsOptional()
  @IsEnum(LicenseCodeTier)
  tier?: LicenseCodeTier;
}

/** 后台批量生成激活码 */
export class GenerateLicenseDto {
  @ApiProperty({ description: "生成数量 1～500", example: 10 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  count: number;

  @ApiPropertyOptional({ description: "备注（如闲鱼买家 ID）" })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string;
}

/** 后台按主键操作激活码（重置 / 吊销） */
export class LicenseIdDto {
  @ApiProperty({ description: "激活码主键", example: 1 })
  @Type(() => Number)
  @IsInt()
  @Min(1)
  licenseId: number;
}

/** 后台修改激活码备注 */
export class UpdateLicenseRemarkDto extends LicenseIdDto {
  @ApiPropertyOptional({ description: "备注（如闲鱼买家 ID），空串视为清空", nullable: true })
  @IsOptional()
  @IsString()
  @MaxLength(200)
  remark?: string | null;
}

/** 后台修改激活码功能档位 */
export class UpdateLicenseTierDto extends LicenseIdDto {
  @ApiProperty({ description: "功能档位", enum: LicenseCodeTier })
  @IsEnum(LicenseCodeTier)
  tier: LicenseCodeTier;
}

/** 后台激活码列表项（不含下发码 licenseToken） */
export class LicenseItemDto {
  @ApiProperty({ description: "主键" })
  licenseId: number;

  @ApiProperty({ description: "激活码" })
  code: string;

  @ApiProperty({ description: "状态", enum: LicenseCodeStatus })
  licenseStatus: LicenseCodeStatus;

  @ApiProperty({ description: "功能档位", enum: LicenseCodeTier })
  tier: LicenseCodeTier;

  @ApiPropertyOptional({ description: "绑定机器码", nullable: true })
  machineId: string | null;

  @ApiPropertyOptional({ description: "关联用户 ID", nullable: true })
  userId: number | null;

  @ApiPropertyOptional({ description: "激活时间", nullable: true })
  activatedAt: Date | null;

  @ApiPropertyOptional({ description: "备注", nullable: true })
  remark: string | null;

  @ApiProperty({ description: "创建时间" })
  createTime: Date;
}
