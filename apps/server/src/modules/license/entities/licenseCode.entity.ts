import { Column, CreateDateColumn, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/** 买断激活码状态 */
/** 激活码功能档位：普通 / 开发者 */
export enum LicenseCodeTier {
  /** 普通买断用户 */
  Standard = "standard",
  /** 开发者：可使用隐藏批量入口 */
  Developer = "developer"
}

export enum LicenseCodeStatus {
  /** 未激活：可被任意机器首次绑定 */
  Unused = "unused",
  /** 已激活：已绑定 machineId + licenseToken */
  Activated = "activated",
  /** 已吊销：不可再激活 */
  Revoked = "revoked"
}

/**
 * 云相册备份助手买断激活码
 * 职责：激活码 ↔ 机器码 ↔ 下发码 三元绑定；不挂后台菜单
 * 适用：闲鱼发售一机一码
 */
@Entity("license_code", { comment: "买断激活码（相册 CS）" })
@Index("UQ_license_code_code", ["code"], { unique: true })
@Index("UQ_license_code_token", ["licenseToken"], { unique: true })
export class LicenseCodeEntity {
  @PrimaryGeneratedColumn({ type: "int", name: "license_id", comment: "主键" })
  public licenseId: number;

  @Column({ type: "varchar", name: "code", length: 64, comment: "激活码" })
  public code: string;

  @Column({
    type: "enum",
    enum: LicenseCodeStatus,
    name: "license_status",
    default: LicenseCodeStatus.Unused,
    comment: "激活状态"
  })
  public licenseStatus: LicenseCodeStatus;

  @Column({
    type: "enum",
    enum: LicenseCodeTier,
    name: "tier",
    default: LicenseCodeTier.Standard,
    comment: "功能档位：standard / developer"
  })
  public tier: LicenseCodeTier;

  @Column({
    type: "varchar",
    name: "machine_id",
    length: 128,
    nullable: true,
    default: null,
    comment: "绑定机器码"
  })
  public machineId: string | null;

  @Column({
    type: "varchar",
    name: "license_token",
    length: 64,
    nullable: true,
    default: null,
    comment: "下发给客户端的唯一码"
  })
  public licenseToken: string | null;

  /**
   * 激活时创建的 sys_user.user_id；重置后仍保留，同机再激活可复用
   * @note 逻辑外键，不建库级 FK
   */
  @Column({
    type: "int",
    name: "user_id",
    nullable: true,
    default: null,
    comment: "关联用户ID"
  })
  public userId: number | null;

  @Column({
    type: "datetime",
    name: "activated_at",
    nullable: true,
    default: null,
    comment: "首次激活时间"
  })
  public activatedAt: Date | null;

  @Column({
    type: "varchar",
    name: "remark",
    length: 200,
    nullable: true,
    default: null,
    comment: "备注（如闲鱼买家 ID）"
  })
  public remark: string | null;

  @CreateDateColumn({
    type: "datetime",
    name: "create_time",
    comment: "创建时间"
  })
  public createTime: Date;
}
