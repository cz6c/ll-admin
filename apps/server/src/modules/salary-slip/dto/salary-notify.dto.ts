import { ApiProperty } from "@nestjs/swagger";
import { IsBoolean } from "class-validator";

/** 上报一次性订阅授权结果 */
export class SalaryNotifySubscribeDto {
  @ApiProperty({ description: "用户是否同意订阅月薪核对提醒", example: true })
  @IsBoolean()
  accepted: boolean;
}

/** 订阅状态，供小程序 requestSubscribeMessage 使用 */
export class SalaryNotifyStatusDto {
  @ApiProperty({ description: "剩余可发送次数（一次性订阅为 0 或 1）", example: 0 })
  quota: number;
  @ApiProperty({ description: "是否需要再次拉起授权（quota < 1）", example: true })
  needSubscribe: boolean;
  @ApiProperty({ description: "订阅消息模板 ID，前端勿写死", example: "TEMPLATE_ID" })
  templateId: string;
}
