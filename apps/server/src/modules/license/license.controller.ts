/**
 * 买断授权 HTTP 入口
 * 职责：客户端激活 / 启动校验（免登白名单）；
 *       后台激活管理 /license/admin/*（登录鉴权，勿加入白名单）
 */
import { Body, Controller, Get, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiBody, ApiOperation, ApiTags } from "@nestjs/swagger";
import { ApiResult } from "@/common/decorator";
import { ActivateLicenseDto, ActivateLicenseResultDto, VerifyLicenseDto, VerifyLicenseResultDto } from "./dto/activateLicense.dto";
import { GenerateLicenseDto, LicenseIdDto, LicenseItemDto, ListLicenseDto, UpdateLicenseRemarkDto, UpdateLicenseTierDto } from "./dto/adminLicense.dto";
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

  @ApiOperation({ summary: "已激活设备启动校验" })
  @ApiBody({ type: VerifyLicenseDto })
  @ApiResult(VerifyLicenseResultDto)
  @Post("verify")
  verify(@Body() dto: VerifyLicenseDto) {
    return this.licenseService.verify(dto);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-列表" })
  @ApiResult(LicenseItemDto, true, true)
  @Get("admin/list")
  adminList(@Query() query: ListLicenseDto) {
    return this.licenseService.adminList(query);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-批量生成激活码" })
  @ApiBody({ type: GenerateLicenseDto })
  @Post("admin/generate")
  adminGenerate(@Body() dto: GenerateLicenseDto) {
    return this.licenseService.adminGenerate(dto);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-解绑/重置（回到未激活）" })
  @ApiBody({ type: LicenseIdDto })
  @Post("admin/reset")
  adminReset(@Body() dto: LicenseIdDto) {
    return this.licenseService.adminReset(dto.licenseId);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-吊销" })
  @ApiBody({ type: LicenseIdDto })
  @Post("admin/revoke")
  adminRevoke(@Body() dto: LicenseIdDto) {
    return this.licenseService.adminRevoke(dto.licenseId);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-修改功能档位" })
  @ApiBody({ type: UpdateLicenseTierDto })
  @Post("admin/tier")
  adminUpdateTier(@Body() dto: UpdateLicenseTierDto) {
    return this.licenseService.adminUpdateTier(dto);
  }

  @ApiBearerAuth()
  @ApiOperation({ summary: "激活管理-修改备注" })
  @ApiBody({ type: UpdateLicenseRemarkDto })
  @Post("admin/remark")
  adminUpdateRemark(@Body() dto: UpdateLicenseRemarkDto) {
    return this.licenseService.adminUpdateRemark(dto);
  }
}
