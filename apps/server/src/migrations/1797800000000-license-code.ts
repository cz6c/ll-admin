import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 云相册备份助手买断激活码表
 * 激活码 ↔ 机器码 ↔ 下发码；幂等建表
 */
export class LicenseCode1797800000000 implements MigrationInterface {
  name = "LicenseCode1797800000000";

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable("license_code")) {
      return;
    }
    await queryRunner.query(
      `CREATE TABLE \`license_code\` (
        \`license_id\` int NOT NULL AUTO_INCREMENT COMMENT '主键',
        \`code\` varchar(64) NOT NULL COMMENT '激活码',
        \`license_status\` enum ('unused', 'activated', 'revoked') NOT NULL DEFAULT 'unused' COMMENT '激活状态',
        \`machine_id\` varchar(128) NULL COMMENT '绑定机器码',
        \`license_token\` varchar(64) NULL COMMENT '下发给客户端的唯一码',
        \`activated_at\` datetime NULL COMMENT '首次激活时间',
        \`remark\` varchar(200) NULL COMMENT '备注（如闲鱼买家 ID）',
        \`create_time\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '创建时间',
        PRIMARY KEY (\`license_id\`),
        UNIQUE KEY \`UQ_license_code_code\` (\`code\`),
        UNIQUE KEY \`UQ_license_code_token\` (\`license_token\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='买断激活码（相册 CS）'`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable("license_code")) {
      await queryRunner.query(`DROP TABLE \`license_code\``);
    }
  }
}
