import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";
// import { Exclude } from 'class-transformer';
import { BaseEntity } from "@/common/entities/base";
import { UserSexEnum, UserTypeEnum } from "@/common/enum/dict";

@Entity("sys_user", { comment: "用户信息表" })
@Index("idx_sys_user_dept_id", ["deptId"])
export class UserEntity extends BaseEntity {
  @PrimaryGeneratedColumn({ type: "int", name: "user_id", comment: "用户ID" })
  public userId: number;

  @Column({ type: "int", name: "dept_id", default: null, comment: "部门ID" })
  public deptId: number;

  @Column({
    type: "varchar",
    name: "user_name",
    length: 50,
    comment: "用户账号"
  })
  public userName: string;

  @Column({
    type: "varchar",
    name: "nick_name",
    length: 50,
    comment: "用户昵称"
  })
  public nickName: string;

  //00系统用户
  @Column({
    type: "enum",
    enum: UserTypeEnum,
    default: UserTypeEnum.CUSTOM,
    name: "user_type",
    comment: "用户类型"
  })
  public userType: UserTypeEnum;

  @Column({
    type: "varchar",
    name: "login_type",
    length: 20,
    default: "admin",
    comment: "登录类型：admin/weixin"
  })
  public loginType: string;

  @Column({
    type: "varchar",
    name: "openid",
    length: 128,
    nullable: true,
    default: null,
    unique: true,
    comment: "微信 openid"
  })
  public openid: string | null;

  /**
   * 拉新渠道来源：微信静默登录首次创建时写入；已存在且为空时可补写一次，有值后不覆盖
   */
  @Column({
    type: "varchar",
    name: "source",
    length: 32,
    nullable: true,
    default: null,
    comment: "拉新渠道来源（微信首次归因）"
  })
  public source: string | null;

  @Column({
    type: "tinyint",
    name: "salary_notify_quota",
    default: 0,
    comment: "月薪核对订阅剩余可发送次数"
  })
  public salaryNotifyQuota: number;

  @Column({
    type: "varchar",
    name: "salary_notify_last_period",
    length: 7,
    nullable: true,
    default: null,
    comment: "上次成功提醒的工资所属月 YYYY-MM"
  })
  public salaryNotifyLastPeriod: string | null;

  @Column({
    type: "varchar",
    name: "email",
    length: 50,
    default: "",
    comment: "邮箱"
  })
  public email: string;

  @Column({
    type: "varchar",
    name: "phonenumber",
    default: "",
    length: 11,
    comment: "手机号码"
  })
  public phonenumber: string;

  @Column({
    type: "enum",
    enum: UserSexEnum,
    default: UserSexEnum.UNKNOWN,
    name: "sex",
    comment: "性别"
  })
  public sex: UserSexEnum;

  @Column({ type: "varchar", name: "avatar", default: "", comment: "头像地址" })
  public avatar: string;

  // @Exclude() // 输出屏蔽密码
  @Column({ type: "varchar", length: 100, comment: "用户登录密码" })
  public password: string;

  @Column({
    type: "varchar",
    name: "login_ip",
    length: 50,
    comment: "最后登录IP"
  })
  public loginIp: string;

  @Column({ type: "timestamp", name: "login_date", comment: "最后登录时间" })
  public loginDate: Date;

  @Column({
    type: "varchar",
    name: "remark",
    length: 500,
    default: "",
    comment: "备注"
  })
  public remark: string;
}
