import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * license_code 增加关联用户 ID
 * 激活时写入 sys_user；逻辑外键，不建库级 FK；重置后仍保留以便同机复用
 */
export class LicenseCodeUserId1797909427586 implements MigrationInterface {
  name = "LicenseCodeUserId1797909427586";

  /** 已有库补列；全新库若已导含 user_id 的 init.sql 则跳过 */
  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("license_code"))) {
      return;
    }
    if (await queryRunner.hasColumn("license_code", "user_id")) {
      return;
    }
    await queryRunner.query("ALTER TABLE `license_code` ADD `user_id` int NULL COMMENT '关联用户ID' AFTER `license_token`");
  }

  /** 回滚时去掉关联列；用户行本身保留 */
  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("license_code"))) {
      return;
    }
    if (!(await queryRunner.hasColumn("license_code", "user_id"))) {
      return;
    }
    await queryRunner.query("ALTER TABLE `license_code` DROP COLUMN `user_id`");
  }
}
