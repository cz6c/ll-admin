import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 激活码增加功能档位 tier（standard / developer）
 * 默认 standard；后台可改，客户端据此显示开发者入口
 */
export class LicenseCodeTier1798000000000 implements MigrationInterface {
  name = "LicenseCodeTier1798000000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      "ALTER TABLE `license_code` ADD `tier` enum ('standard', 'developer') NOT NULL DEFAULT 'standard' COMMENT '功能档位：standard / developer' AFTER `license_status`"
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query("ALTER TABLE `license_code` DROP COLUMN `tier`");
  }
}
