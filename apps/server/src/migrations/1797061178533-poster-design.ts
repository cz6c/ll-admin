import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * 海报设计稿表：Fabric JSON + 列表封面缩略图
 */
export class PosterDesign1797061178533 implements MigrationInterface {
  name = "PosterDesign1797061178533";

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable("poster_design")) {
      return;
    }
    await queryRunner.query(
      `CREATE TABLE \`poster_design\` (
        \`status\` enum ('0', '1') NOT NULL DEFAULT '0' COMMENT '状态',
        \`del_flag\` enum ('0', '1') NOT NULL DEFAULT '0' COMMENT '删除标志',
        \`create_by\` int NULL COMMENT '创建者',
        \`create_time\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) COMMENT '创建时间',
        \`update_by\` int NULL COMMENT '更新者',
        \`update_time\` datetime(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6) COMMENT '更新时间',
        \`design_id\` int NOT NULL AUTO_INCREMENT COMMENT '设计稿ID',
        \`user_id\` int NOT NULL COMMENT '用户ID',
        \`title\` varchar(100) NOT NULL DEFAULT '未命名设计' COMMENT '设计标题',
        \`canvas_json\` longtext NOT NULL COMMENT '画布 Fabric JSON',
        \`cover_data\` mediumtext NULL COMMENT '封面缩略图 data URL',
        PRIMARY KEY (\`design_id\`),
        KEY \`idx_poster_design_user_list\` (\`user_id\`, \`del_flag\`)
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci COMMENT='海报设计稿表'`
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (await queryRunner.hasTable("poster_design")) {
      await queryRunner.query(`DROP TABLE \`poster_design\``);
    }
  }
}
