import { ApiProperty } from "@nestjs/swagger";
import { IsNotEmpty, IsString, Length, Matches } from "class-validator";

/**
 * 客户端激活入参
 * code：卖家发放的激活码；machineId：客户端上报的机器指纹
 */
export class ActivateLicenseDto {
  @ApiProperty({ description: "激活码" })
  @IsString()
  @IsNotEmpty()
  @Length(8, 64)
  @Matches(/^[A-Za-z0-9-]+$/, { message: "激活码格式不正确" })
  code: string;

  @ApiProperty({ description: "机器码（客户端采集）" })
  @IsString()
  @IsNotEmpty()
  @Length(16, 128)
  @Matches(/^[a-fA-F0-9]+$/, { message: "机器码格式不正确" })
  machineId: string;
}

/** 激活成功出参 */
export class ActivateLicenseResultDto {
  @ApiProperty({ description: "下发唯一码，客户端落盘后凭此本地通行" })
  licenseToken: string;

  @ApiProperty({ description: "激活时创建或复用的用户 ID" })
  userId: number;

  @ApiProperty({ description: "功能档位 standard / developer", example: "standard" })
  tier: string;
}

/**
 * 客户端启动校验入参
 * 已激活设备用下发码 + 机器码向服务端确认授权仍有效
 */
export class VerifyLicenseDto {
  @ApiProperty({ description: "激活时下发的唯一码" })
  @IsString()
  @IsNotEmpty()
  @Length(16, 64)
  @Matches(/^[a-fA-F0-9]+$/, { message: "下发码格式不正确" })
  licenseToken: string;

  @ApiProperty({ description: "机器码（客户端采集）" })
  @IsString()
  @IsNotEmpty()
  @Length(16, 128)
  @Matches(/^[a-fA-F0-9]+$/, { message: "机器码格式不正确" })
  machineId: string;
}

/** 校验成功出参 */
export class VerifyLicenseResultDto {
  @ApiProperty({ description: "关联用户 ID" })
  userId: number;

  @ApiProperty({ description: "功能档位 standard / developer", example: "standard" })
  tier: string;
}
