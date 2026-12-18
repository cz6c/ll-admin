/**
 * 买断授权 HTTP 入口（无登录，走全局白名单）
 * 职责：客户端激活；不挂后台菜单
 */
import { Body, Controller, Post } from "@nestjs/common";
import { ApiBody, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ApiResult } from "@/common/decorator";
import { ActivateLicenseDto, ActivateLicenseResultDto } from "./dto/activateLicense.dto";
import { LicenseService } from "./license.service";

@ApiTags("license")
@Controller("license")
export class LicenseController {
  constructor(private readonly licenseService: LicenseService) {}

  @ApiOperation({ summary: "激活码激活（一机一码）" })
  @ApiBody({ type: ActivateLicenseDto })
  @ApiResult(ActivateLicenseResultDto)
  @Post("activate")
  activate(@Body() dto: ActivateLicenseDto) {
    return this.licenseService.activate(dto);
  }
}
