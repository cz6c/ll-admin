import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { LicenseCodeEntity } from "./entities/licenseCode.entity";
import { LicenseController } from "./license.controller";
import { LicenseService } from "./license.service";

/**
 * 买断授权模块
 * 独立表 license_code；激活接口白名单免登
 */
@Module({
  imports: [TypeOrmModule.forFeature([LicenseCodeEntity])],
  controllers: [LicenseController],
  providers: [LicenseService],
  exports: [LicenseService]
})
export class LicenseModule {}
