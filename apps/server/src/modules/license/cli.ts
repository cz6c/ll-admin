/**
 * 买断激活码 CLI
 * 用法：
 *   pnpm --filter @apps/server license:gen -- 10
 *   pnpm --filter @apps/server license:reset -- ABCD-EFGH-IJKL-MNOP
 *   pnpm --filter @apps/server license:revoke -- ABCD-EFGH-IJKL-MNOP
 * @note 依赖已配置的 DB（dev.yml / prod.yml）；不经 Nest HTTP
 */
import { randomBytes } from "crypto";
import { DataSource } from "typeorm";
import type { Repository } from "typeorm";
import configuration from "@/config/index";
import { buildMysqlTypeOrmOptions } from "@/config/typeorm-options";
import { DelFlagEnum } from "@/common/enum/dict";
import { UserEntity } from "../system/user/entities/user.entity";
import { LicenseCodeEntity, LicenseCodeStatus } from "./entities/licenseCode.entity";

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  if (!cmd || !["gen", "reset", "revoke"].includes(cmd)) {
    console.error("用法: license:gen <n> | license:reset <code> | license:revoke <code>");
    process.exit(1);
  }

  const config = configuration();
  const ds = new DataSource(
    buildMysqlTypeOrmOptions(config.db.mysql, {
      entities: [LicenseCodeEntity, UserEntity],
      synchronize: false
    })
  );
  await ds.initialize();
  const repo = ds.getRepository(LicenseCodeEntity);
  const userRepo = ds.getRepository(UserEntity);

  try {
    if (cmd === "gen") {
      const count = Math.min(500, Math.max(1, Number(arg) || 1));
      const codes: string[] = [];
      for (let i = 0; i < count; i++) {
        codes.push(await insertCode(repo));
      }
      console.log(codes.join("\n"));
      console.error(`已生成 ${codes.length} 个激活码`);
    } else if (cmd === "reset") {
      if (!arg) throw new Error("缺少激活码");
      const code = arg.trim().toUpperCase();
      const row = await repo.findOne({ where: { code } });
      if (!row) throw new Error("激活码不存在");
      if (row.licenseStatus === LicenseCodeStatus.Revoked) throw new Error("已吊销，无法重置");
      row.licenseStatus = LicenseCodeStatus.Unused;
      row.machineId = null;
      row.licenseToken = null;
      row.activatedAt = null;
      await repo.save(row);
      console.log(`已重置: ${code}`);
    } else if (cmd === "revoke") {
      if (!arg) throw new Error("缺少激活码");
      const code = arg.trim().toUpperCase();
      const row = await repo.findOne({ where: { code } });
      if (!row) throw new Error("激活码不存在");
      row.licenseStatus = LicenseCodeStatus.Revoked;
      await repo.save(row);
      if (row.userId) {
        await userRepo.update({ userId: row.userId }, { delFlag: DelFlagEnum.DELETE });
      }
      console.log(`已吊销: ${code}`);
    }
  } finally {
    await ds.destroy();
  }
}

async function insertCode(repo: Repository<LicenseCodeEntity>): Promise<string> {
  for (let attempt = 0; attempt < 8; attempt++) {
    const raw = randomBytes(8).toString("hex").toUpperCase();
    const code = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
    const exists = await repo.findOne({ where: { code } });
    if (exists) continue;
    await repo.save(
      repo.create({
        code,
        licenseStatus: LicenseCodeStatus.Unused,
        machineId: null,
        licenseToken: null,
        userId: null,
        activatedAt: null,
        remark: null
      })
    );
    return code;
  }
  throw new Error("生成失败");
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
