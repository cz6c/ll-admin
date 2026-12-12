import { BaseEntity } from "@/common/entities/base";
import { Column, Entity, Index, PrimaryGeneratedColumn } from "typeorm";

/**
 * 海报设计稿实体
 * 职责：按用户持久化 Fabric JSON 与列表封面缩略图
 * 适用：posterH5 主页列表 / 编辑器「保存设计」
 */
@Entity("poster_design", { comment: "海报设计稿表" })
@Index("idx_poster_design_user_list", ["userId", "delFlag"])
export class PosterDesignEntity extends BaseEntity {
  @PrimaryGeneratedColumn({ type: "int", name: "design_id", comment: "设计稿ID" })
  public designId: number;

  /** 逻辑外键：sys_user.user_id；不建库级 FK */
  @Column({ type: "int", name: "user_id", comment: "用户ID" })
  public userId: number;

  @Column({ type: "varchar", name: "title", length: 100, default: "未命名设计", comment: "设计标题" })
  public title: string;

  /** Fabric canvas.toJSON 序列化全文 */
  @Column({ type: "longtext", name: "canvas_json", comment: "画布 Fabric JSON" })
  public canvasJson: string;

  /**
   * 列表封面：JPEG data URL（缩略图）
   * @note 存库避免强依赖上传服务；体积由前端压缩控制
   */
  @Column({ type: "mediumtext", name: "cover_data", nullable: true, comment: "封面缩略图 data URL" })
  public coverData: string | null;
}
