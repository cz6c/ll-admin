import { Injectable } from "@nestjs/common";
import { InjectRepository } from "@nestjs/typeorm";
import { Not, Repository } from "typeorm";
import { createHash, randomBytes } from "crypto";
import * as bcrypt from "bcryptjs";
import { dateUtil, generateUUID } from "@llcz/common";
import { ResultData } from "@/common/utils/result";
import { DelFlagEnum, UserTypeEnum } from "@/common/enum/dict";
import { UserEntity } from "../system/user/entities/user.entity";
import { ActivateLicenseDto, VerifyLicenseDto } from "./dto/activateLicense.dto";
import { GenerateLicenseDto, ListLicenseDto, UpdateLicenseRemarkDto, UpdateLicenseTierDto } from "./dto/adminLicense.dto";
import { LicenseCodeEntity, LicenseCodeStatus, LicenseCodeTier } from "./entities/licenseCode.entity";

/** 相册激活用户来源标识，写入 sys_user.source */
const ALBUM_USER_SOURCE = "album";
/** 相册激活用户登录类型，与 admin / weixin 区分 */
const ALBUM_LOGIN_TYPE = "album";

/**
 * 买断授权业务
 * 职责：一机一码激活与启动校验；生成/重置/吊销；按机器码创建或复用 sys_user
 */
@Injectable()
export class LicenseService {
  constructor(
    @InjectRepository(LicenseCodeEntity)
    private readonly licenseRep: Repository<LicenseCodeEntity>,
    @InjectRepository(UserEntity)
    private readonly userRep: Repository<UserEntity>
  ) {}

  /**
   * 激活：绑定 machineId，下发或回传 licenseToken，并确保关联用户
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
        const userId = await this.ensureAlbumUser(row, machineId, code);
        return ResultData.ok({ licenseToken: row.licenseToken, userId, tier: row.tier || LicenseCodeTier.Standard }, "已激活");
      }
      return ResultData.fail(4003, "该激活码已在其他设备使用，请联系卖家解绑");
    }

    const licenseToken = this.createLicenseToken();
    row.licenseStatus = LicenseCodeStatus.Activated;
    row.machineId = machineId;
    row.licenseToken = licenseToken;
    row.activatedAt = dateUtil().toDate();
    const userId = await this.ensureAlbumUser(row, machineId, code);
    row.userId = userId;
    await this.licenseRep.save(row);
    return ResultData.ok({ licenseToken, userId, tier: row.tier || LicenseCodeTier.Standard }, "激活成功");
  }

  /**
   * 启动校验：token + 机器码须仍对应当前已激活记录
   * 旧数据无 userId 时在此补建用户
   */
  async verify(dto: VerifyLicenseDto) {
    const licenseToken = dto.licenseToken.trim().toLowerCase();
    const machineId = dto.machineId.trim().toLowerCase();
    const row = await this.licenseRep.findOne({ where: { licenseToken } });
    if (!row) {
      return ResultData.fail(4004, "授权已失效，请重新激活");
    }
    if (row.licenseStatus === LicenseCodeStatus.Revoked) {
      return ResultData.fail(4002, "激活码已吊销");
    }
    if (row.licenseStatus !== LicenseCodeStatus.Activated || !row.licenseToken) {
      return ResultData.fail(4004, "授权已失效，请重新激活");
    }
    if (row.machineId !== machineId) {
      return ResultData.fail(4005, "授权与本机不匹配，请重新激活");
    }
    const userId = await this.ensureAlbumUser(row, machineId, row.code);
    return ResultData.ok({ userId, tier: row.tier || LicenseCodeTier.Standard }, "授权有效");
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
   * 保留 userId，同机再激活可复用原用户；用户不停用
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
   * 吊销激活码（不可再激活），并停用关联用户
   */
  async revokeCode(codeRaw: string): Promise<boolean> {
    const code = codeRaw.trim().toUpperCase();
    const row = await this.licenseRep.findOne({ where: { code } });
    if (!row) return false;
    row.licenseStatus = LicenseCodeStatus.Revoked;
    await this.licenseRep.save(row);
    await this.disableAlbumUser(row.userId);
    return true;
  }

  // ————————————————————————————————————————————————
  // 后台激活管理（登录鉴权，不进白名单）
  // ————————————————————————————————————————————————

  /** 列表：按激活码 / 状态 / 备注筛选并分页；不返回下发码 licenseToken */
  async adminList(query: ListLicenseDto) {
    const qb = this.licenseRep
      .createQueryBuilder("entity")
      .select([
        "entity.licenseId",
        "entity.code",
        "entity.licenseStatus",
        "entity.tier",
        "entity.machineId",
        "entity.userId",
        "entity.activatedAt",
        "entity.remark",
        "entity.createTime"
      ]);
    if (query.code?.trim()) {
      qb.andWhere("entity.code LIKE :code", { code: `%${query.code.trim().toUpperCase()}%` });
    }
    if (query.licenseStatus) {
      qb.andWhere("entity.licenseStatus = :licenseStatus", { licenseStatus: query.licenseStatus });
    }
    if (query.remark?.trim()) {
      qb.andWhere("entity.remark LIKE :remark", { remark: `%${query.remark.trim()}%` });
    }
    if (query.tier) {
      qb.andWhere("entity.tier = :tier", { tier: query.tier });
    }
    qb.orderBy("entity.licenseId", "DESC");
    if (query.pageSize && query.pageNum) {
      qb.skip(query.pageSize * (query.pageNum - 1)).take(query.pageSize);
    }
    const [list, total] = await qb.getManyAndCount();
    return ResultData.ok({ list, total });
  }

  /** 批量生成激活码，返回本次生成的码供后台展示 / 复制 */
  async adminGenerate(dto: GenerateLicenseDto) {
    const codes = await this.generateCodes(dto.count, dto.remark);
    return ResultData.ok({ codes });
  }

  /** 解绑 / 重置：清空机器绑定与下发码，回到未激活；已吊销不可重置（与 CLI 一致） */
  async adminReset(licenseId: number) {
    const row = await this.licenseRep.findOne({ where: { licenseId } });
    if (!row) {
      return ResultData.fail(404, "激活码不存在");
    }
    if (row.licenseStatus === LicenseCodeStatus.Revoked) {
      return ResultData.fail(400, "已吊销，无法重置");
    }
    // 条件更新：避免与并发吊销互相覆盖；userId 保留供同机复用
    const result = await this.licenseRep.update(
      { licenseId, licenseStatus: Not(LicenseCodeStatus.Revoked) },
      {
        licenseStatus: LicenseCodeStatus.Unused,
        machineId: null,
        licenseToken: null,
        activatedAt: null
      }
    );
    if (!result.affected) {
      return ResultData.fail(400, "已吊销，无法重置");
    }
    return ResultData.ok();
  }

  /** 吊销：之后不可再激活；同时作废已下发码并停用关联用户 */
  async adminRevoke(licenseId: number) {
    const row = await this.licenseRep.findOne({ where: { licenseId } });
    if (!row) {
      return ResultData.fail(404, "激活码不存在");
    }
    if (row.licenseStatus === LicenseCodeStatus.Revoked) {
      return ResultData.fail(400, "该激活码已吊销");
    }
    await this.licenseRep.update({ licenseId }, { licenseStatus: LicenseCodeStatus.Revoked });
    await this.disableAlbumUser(row.userId);
    return ResultData.ok();
  }

  /** 修改备注（如闲鱼买家 ID）；空串清空 */
  async adminUpdateTier(dto: UpdateLicenseTierDto) {
    const row = await this.licenseRep.findOne({ where: { licenseId: dto.licenseId } });
    if (!row) {
      return ResultData.fail(404, "激活码不存在");
    }
    row.tier = dto.tier;
    await this.licenseRep.save(row);
    return ResultData.ok(null, "已更新档位");
  }

  async adminUpdateRemark(dto: UpdateLicenseRemarkDto) {
    const row = await this.licenseRep.findOne({ where: { licenseId: dto.licenseId } });
    if (!row) {
      return ResultData.fail(404, "激活码不存在");
    }
    const remark = dto.remark == null ? null : dto.remark.trim() || null;
    await this.licenseRep.update({ licenseId: dto.licenseId }, { remark });
    return ResultData.ok();
  }

  /**
   * 按机器码确保相册用户：同机换激活码仍复用同一 userId
   */
  private async ensureAlbumUser(row: LicenseCodeEntity, machineId: string, code: string): Promise<number> {
    const userName = this.buildAlbumUserName(machineId);
    const existing = await this.userRep.findOne({ where: { userName } });
    if (existing) {
      return this.bindAlbumUser(row, existing, machineId, code);
    }

    const loginDate = dateUtil().toDate();
    const password = bcrypt.hashSync(generateUUID(), bcrypt.genSaltSync(10));
    const created = await this.userRep.save(
      this.userRep.create({
        userName,
        nickName: userName,
        password,
        loginIp: "",
        loginDate,
        userType: UserTypeEnum.CUSTOM,
        loginType: ALBUM_LOGIN_TYPE,
        source: ALBUM_USER_SOURCE,
        remark: this.buildAlbumUserRemark(machineId, code)
      })
    );
    return this.bindAlbumUser(row, created, machineId, code);
  }

  /**
   * 把激活记录挂到用户上：启用用户、刷新备注中的当前激活码、回写 license.userId
   */
  private async bindAlbumUser(row: LicenseCodeEntity, user: UserEntity, machineId: string, code: string): Promise<number> {
    const remark = this.buildAlbumUserRemark(machineId, code);
    const patch: Partial<UserEntity> = {};
    if (user.delFlag !== DelFlagEnum.NORMAL) {
      patch.delFlag = DelFlagEnum.NORMAL;
    }
    if (user.remark !== remark) {
      patch.remark = remark;
    }
    if (Object.keys(patch).length) {
      await this.userRep.update({ userId: user.userId }, patch);
    }
    if (row.userId !== user.userId) {
      row.userId = user.userId;
      await this.licenseRep.update({ licenseId: row.licenseId }, { userId: user.userId });
    }
    return user.userId;
  }

  /** 吊销时停用关联用户；无 userId 则跳过 */
  private async disableAlbumUser(userId: number | null) {
    if (!userId) return;
    await this.userRep.update({ userId }, { delFlag: DelFlagEnum.DELETE });
  }

  /** userName 上限 50：album_ + sha256(机器码) 前 16 位 */
  private buildAlbumUserName(machineId: string) {
    const hash = createHash("sha256").update(machineId).digest("hex").slice(0, 16);
    return `album_${hash}`;
  }

  /** 备注记下机器码与当前激活码，便于后台对照；激活码可变 */
  private buildAlbumUserRemark(machineId: string, code: string) {
    return `相册激活 machineId=${machineId} code=${code}`;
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
          userId: null,
          activatedAt: null,
          remark: remark?.trim() || null
        })
      );
      return code;
    }
    throw new Error("生成激活码失败：唯一冲突过多");
  }
}
