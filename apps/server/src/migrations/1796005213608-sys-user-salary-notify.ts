import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * sys_user 增加月薪核对一次性订阅提醒字段：剩余发送次数、上次成功提醒所属月
 */
export class SysUserSalaryNotify1796005213608 implements MigrationInterface {
  name = "SysUserSalaryNotify1796005213608";

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("sys_user"))) {
      return;
    }
    if (!(await queryRunner.hasColumn("sys_user", "salary_notify_quota"))) {
      await queryRunner.query(
        "ALTER TABLE `sys_user` ADD `salary_notify_quota` tinyint NOT NULL DEFAULT 0 COMMENT '月薪核对订阅剩余可发送次数'"
      );
    }
    if (!(await queryRunner.hasColumn("sys_user", "salary_notify_last_period"))) {
      await queryRunner.query(
        "ALTER TABLE `sys_user` ADD `salary_notify_last_period` varchar(7) NULL COMMENT '上次成功提醒的工资所属月 YYYY-MM'"
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("sys_user"))) {
      return;
    }
    if (await queryRunner.hasColumn("sys_user", "salary_notify_last_period")) {
      await queryRunner.query("ALTER TABLE `sys_user` DROP COLUMN `salary_notify_last_period`");
    }
    if (await queryRunner.hasColumn("sys_user", "salary_notify_quota")) {
      await queryRunner.query("ALTER TABLE `sys_user` DROP COLUMN `salary_notify_quota`");
    }
  }
}
