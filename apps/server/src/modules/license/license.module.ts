import { Module } from "@nestjs/common";
import { TypeOrmModule } from "@nestjs/typeorm";
import { UserEntity } from "../system/user/entities/user.entity";
import { LicenseCodeEntity } from "./entities/licenseCode.entity";
import { LicenseController } from "./license.controller";
import { LicenseService } from "./license.service";

/**
 * 买断授权模块
 * 独立表 license_code；激活/校验接口白名单免登；激活时写入 sys_user
 */
@Module({
  imports: [TypeOrmModule.forFeature([LicenseCodeEntity, UserEntity])],
  controllers: [LicenseController],
  providers: [LicenseService],
  exports: [LicenseService]
})
export class LicenseModule {}
