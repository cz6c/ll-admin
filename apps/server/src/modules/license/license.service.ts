import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { randomBytes } from "crypto";
import { ResultData } from "@/common/utils/result";
import { ActivateLicenseDto } from "./dto/activateLicense.dto";
import { LicenseCodeEntity, LicenseCodeStatus } from "./entities/licenseCode.entity";

/**
 * 买断授权业务
 * 职责：一机一码激活；生成/重置/吊销激活码（CLI）
 */
@Injectable()
export class LicenseService {
  constructor(
    @InjectRepository(LicenseCodeEntity)
    private readonly licenseRep: Repository<LicenseCodeEntity>
  ) {}

  /**
   * 激活：绑定 machineId，下发或回传 licenseToken
   * @note 同机重装用原码可取回 token；他机同码拒绝
   */
  async activate(dto: ActivateLicenseDto) {
    const code = dto.code.trim().toUpperCase();
    const machineId = dto.machineId.trim().toLowerCase();

    const row = await this.licenseRep.findOne({ where: { code } });
    if (!row) {
      return ResultData.fail(4001, "激活码无效");
    }
    if (row.licenseStatus === LicenseCodeStatus.Revoked) {
      return ResultData.fail(4002, "激活码已吊销");
    }

    if (row.licenseStatus === LicenseCodeStatus.Activated) {
      if (row.machineId === machineId && row.licenseToken) {
        return ResultData.ok({ licenseToken: row.licenseToken }, "已激活");
      }
      return ResultData.fail(4003, "该激活码已在其他设备使用，请联系卖家解绑");
    }

    const licenseToken = this.createLicenseToken();
    row.licenseStatus = LicenseCodeStatus.Activated;
    row.machineId = machineId;
    row.licenseToken = licenseToken;
    row.activatedAt = new Date();
    await this.licenseRep.save(row);
    return ResultData.ok({ licenseToken }, "激活成功");
  }

  /**
   * 批量生成未使用激活码
   * @param count 数量（1～500）
   * @param remark 可选备注
   */
  async generateCodes(count: number, remark?: string): Promise<string[]> {
    const n = Math.min(500, Math.max(1, Math.floor(count)));
    const codes: string[] = [];
    for (let i = 0; i < n; i++) {
      const code = await this.insertUniqueCode(remark);
      codes.push(code);
    }
    return codes;
  }

  /**
   * 解绑换机：清空 machine/token，状态回到未激活
   */
  async resetCode(codeRaw: string): Promise<boolean> {
    const code = codeRaw.trim().toUpperCase();
    const row = await this.licenseRep.findOne({ where: { code } });
    if (!row) return false;
    if (row.licenseStatus === LicenseCodeStatus.Revoked) return false;
    row.licenseStatus = LicenseCodeStatus.Unused;
    row.machineId = null;
    row.licenseToken = null;
    row.activatedAt = null;
    await this.licenseRep.save(row);
    return true;
  }

  /**
   * 吊销激活码（不可再激活）
   */
  async revokeCode(codeRaw: string): Promise<boolean> {
    const code = codeRaw.trim().toUpperCase();
    const row = await this.licenseRep.findOne({ where: { code } });
    if (!row) return false;
    row.licenseStatus = LicenseCodeStatus.Revoked;
    await this.licenseRep.save(row);
    return true;
  }

  private createLicenseToken(): string {
    return randomBytes(24).toString("hex");
  }

  private createActivationCode(): string {
    const raw = randomBytes(8).toString("hex").toUpperCase();
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
  }

  private async insertUniqueCode(remark?: string): Promise<string> {
    for (let attempt = 0; attempt < 8; attempt++) {
      const code = this.createActivationCode();
      const exists = await this.licenseRep.findOne({ where: { code } });
      if (exists) continue;
      await this.licenseRep.save(
        this.licenseRep.create({
          code,
          licenseStatus: LicenseCodeStatus.Unused,
          machineId: null,
          licenseToken: null,
          activatedAt: null,
          remark: remark?.trim() || null
        })
      );
      return code;
    }
    throw new Error("生成激活码失败：唯一冲突过多");
  }
}
