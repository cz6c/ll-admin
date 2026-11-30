import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * drive_score_record 增加配图 URL 列表字段 images（JSON 数组，可空）
 */
export class DriveScoreImages1796025589925 implements MigrationInterface {
  name = "DriveScoreImages1796025589925";

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("drive_score_record"))) {
      return;
    }
    if (!(await queryRunner.hasColumn("drive_score_record", "images"))) {
      await queryRunner.query(
        "ALTER TABLE `drive_score_record` ADD `images` json NULL COMMENT '配图URL列表 JSON数组'"
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("drive_score_record"))) {
      return;
    }
    if (await queryRunner.hasColumn("drive_score_record", "images")) {
      await queryRunner.query("ALTER TABLE `drive_score_record` DROP COLUMN `images`");
    }
  }
}