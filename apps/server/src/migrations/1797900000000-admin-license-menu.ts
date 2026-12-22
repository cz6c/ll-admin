import type { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Admin 新增「激活管理」菜单（系统管理下）及按钮权限 F
 * - 108 激活管理 /system/license → system/license/index
 * - 1081 生成激活码 add / 1082 修改备注 edit / 1083 解绑重置 reset / 1084 吊销 revoke
 * 幂等：按 menu_id 或 path 已存在则跳过
 */
export class AdminLicenseMenu1797900000000 implements MigrationInterface {
  name = "AdminLicenseMenu1797900000000";

  private readonly buttons = [
    { menuId: 1081, menuName: "生成激活码", orderNum: 1, perm: "add" },
    { menuId: 1082, menuName: "修改备注", orderNum: 2, perm: "edit" },
    { menuId: 1083, menuName: "解绑重置", orderNum: 3, perm: "reset" },
    { menuId: 1084, menuName: "吊销", orderNum: 4, perm: "revoke" }
  ];

  public async up(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("sys_menu"))) {
      return;
    }

    const systemRows: Array<{ menu_id: number }> = await queryRunner.query(
      `SELECT menu_id FROM sys_menu WHERE path = '/system' AND menu_type = 'M' LIMIT 1`
    );
    const systemId = systemRows[0]?.menu_id ?? 1;

    const existing: Array<{ menu_id: number }> = await queryRunner.query(
      `SELECT menu_id FROM sys_menu WHERE menu_id = 108 OR path = '/system/license' LIMIT 1`
    );
    let pageId = existing[0]?.menu_id;
    if (pageId == null) {
      await queryRunner.query(
        `
        INSERT INTO sys_menu (
          status, del_flag, create_by, create_time, update_by, update_time,
          menu_id, menu_name, parent_id, ancestors, order_num, path, component, name,
          is_frame, is_cache, icon, perm, menu_type
        ) VALUES (
          '0', '0', 1, NOW(6), 1, NOW(6),
          108, '激活管理', ?, CONCAT('0,', ?), 9,
          '/system/license', 'system/license/index', 'License',
          '1', '0', 'ant-design:key-outlined', '', 'M'
        )
        `,
        [systemId, systemId]
      );
      pageId = 108;
    }

    for (const btn of this.buttons) {
      const rows: Array<{ menu_id: number }> = await queryRunner.query(
        `SELECT menu_id FROM sys_menu WHERE menu_id = ? OR (parent_id = ? AND menu_type = 'F' AND perm = ?) LIMIT 1`,
        [btn.menuId, pageId, btn.perm]
      );
      if (rows.length) continue;
      await queryRunner.query(
        `
        INSERT INTO sys_menu (
          status, del_flag, create_by, create_time, update_by, update_time,
          menu_id, menu_name, parent_id, ancestors, order_num, path, component, name,
          is_frame, is_cache, icon, perm, menu_type
        ) VALUES (
          '0', '0', 1, NOW(6), 1, NOW(6),
          ?, ?, ?, CONCAT('0,', ?, ',', ?), ?,
          '', '', '', '1', '0', '', ?, 'F'
        )
        `,
        [btn.menuId, btn.menuName, pageId, systemId, pageId, btn.orderNum, btn.perm]
      );
    }
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    if (!(await queryRunner.hasTable("sys_menu"))) {
      return;
    }
    const ids = "108, 1081, 1082, 1083, 1084";
    if (await queryRunner.hasTable("sys_role_menu")) {
      await queryRunner.query(`DELETE FROM sys_role_menu WHERE menu_id IN (${ids})`);
    }
    await queryRunner.query(`DELETE FROM sys_menu WHERE menu_id IN (${ids})`);
  }
}