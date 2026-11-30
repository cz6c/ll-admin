import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectRepository } from "@nestjs/typeorm";
import { Repository } from "typeorm";
import { DelFlagEnum } from "@/common/enum/dict";
import { SUCCESS_CODE, ResultData } from "@/common/utils/result";
import { UserEntity } from "@/modules/system/user/entities/user.entity";
import { WechatService } from "@/plugins/wechat.service";
import { SalaryNotifyStatusDto } from "./dto/salary-notify.dto";
import { SalaryVerifyHistoryEntity } from "./entities/salary-verify-history.entity";
import { SalaryHistoryTypeEnum } from "./enums/salary-history.enum";

const DEFAULT_TIMEZONE = "Asia/Shanghai";

export type SalaryNotifyConfig = {
  enabled: boolean;
  dayOfMonth: number;
  hour: number;
  minute: number;
  timezone: string;
  templateId: string;
  page: string;
  miniprogramState: string;
};

/**
 * 月薪核对一次性订阅提醒：状态查询、授权上报、定时发送。
 * 微信不下发可存储授权码，本地只记录剩余可发送次数。
 */
@Injectable()
export class SalaryNotifyService {
  private readonly logger = new Logger(SalaryNotifyService.name);

  constructor(
    private readonly configService: ConfigService,
    private readonly wechatService: WechatService,
    @InjectRepository(UserEntity)
    private readonly userRep: Repository<UserEntity>
  ) {}

  getConfig(): SalaryNotifyConfig {
    const timezone = this.configService.get<string>("wechat.salaryNotify.timezone") || DEFAULT_TIMEZONE;
    return {
      enabled: this.configService.get<boolean>("wechat.salaryNotify.enabled") !== false,
      dayOfMonth: this.toBoundedInt(this.configService.get("wechat.salaryNotify.dayOfMonth"), 15, 1, 31),
      hour: this.toBoundedInt(this.configService.get("wechat.salaryNotify.hour"), 9, 0, 23),
      minute: this.toBoundedInt(this.configService.get("wechat.salaryNotify.minute"), 0, 0, 59),
      timezone,
      templateId: String(this.configService.get<string>("wechat.salaryNotify.templateId") || ""),
      page: String(this.configService.get<string>("wechat.salaryNotify.page") || "pages/salary/home"),
      miniprogramState: String(this.configService.get<string>("wechat.salaryNotify.miniprogramState") || "formal")
    };
  }

  getStatusPayload(userId: number): Promise<SalaryNotifyStatusDto> {
    return this.buildStatus(userId);
  }

  async getStatus(userId: number) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    return ResultData.ok(await this.buildStatus(userId));
  }

  async reportSubscribe(userId: number, accepted: boolean) {
    if (!userId) {
      return ResultData.fail(400, "缺少用户信息");
    }
    if (accepted) {
      await this.userRep.update({ userId }, { salaryNotifyQuota: 1 });
    }
    return ResultData.ok(await this.buildStatus(userId));
  }

  /** 在历史 upsert 成功响应上附带 needSubscribe / quota，不破坏原有字段 */
  async attachToResult(userId: number, result: ResultData): Promise<ResultData> {
    if (result.code !== SUCCESS_CODE || !result.data || typeof result.data !== "object") {
      return result;
    }
    try {
      const status = await this.buildStatus(userId);
      return ResultData.ok(
        {
          ...result.data,
          quota: status.quota,
          needSubscribe: status.needSubscribe
        },
        result.msg
      );
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "unknown_error";
      this.logger.warn(`attach salary notify status failed: ${message}`);
      return result;
    }
  }

  /**
   * 扫描并发送上月核对提醒。一人失败不影响其余。
   * 成功：quota=0 且写入 last_period；无授权：只清 quota；网络/临时失败：保留 quota。
   */
  async dispatchMonthlyReminders(now = new Date()): Promise<{ total: number; success: number; unauthorized: number; failed: number }> {
    const config = this.getConfig();
    const empty = { total: 0, success: 0, unauthorized: 0, failed: 0 };
    if (!config.enabled) {
      this.logger.log("salary notify skipped: disabled");
      return empty;
    }
    if (!config.templateId) {
      this.logger.error("salary notify skipped: templateId missing");
      return empty;
    }

    const lastPeriod = this.getPreviousMonthPeriod(now, config.timezone);
    const users = await this.findPendingUsers(lastPeriod);
    const summary = { total: users.length, success: 0, unauthorized: 0, failed: 0 };
    const sentAt = this.formatDateTime(now, config.timezone);
    const [yearStr, monthStr] = lastPeriod.split("-");
    const year = Number(yearStr);
    const month = Number(monthStr);
    const thing1 = `请核对${year}年${month}月工资`;

    for (const user of users) {
      try {
        const result = await this.wechatService.sendSubscribeMessage({
          openid: user.openid as string,
          templateId: config.templateId,
          page: config.page,
          miniprogramState: config.miniprogramState,
          data: {
            thing1: { value: thing1 },
            time2: { value: sentAt },
            thing4: { value: "月薪核对" }
          }
        });
        if (result.ok) {
          await this.userRep.update(
            { userId: user.userId },
            { salaryNotifyQuota: 0, salaryNotifyLastPeriod: lastPeriod }
          );
          summary.success += 1;
          continue;
        } else if (result.unauthorized) {
          await this.userRep.update({ userId: user.userId }, { salaryNotifyQuota: 0 });
          summary.unauthorized += 1;
          this.logger.warn(`salary notify unauthorized: userId=${user.userId} errcode=${result.errcode}`);
          continue;
        } else {
          summary.failed += 1;
          this.logger.warn(`salary notify send failed: userId=${user.userId} errcode=${result.errcode} errmsg=${result.errmsg}`);
        }
      } catch (error: unknown) {
        summary.failed += 1;
        const message = error instanceof Error ? error.message : "unknown_error";
        this.logger.warn(`salary notify send error: userId=${user.userId} ${message}`);
      }
    }

    this.logger.log(
      `月薪核对订阅提醒: 应发=${summary.total} 成功=${summary.success} 无授权=${summary.unauthorized} 失败=${summary.failed}`
    );
    return summary;
  }

  /** 上月 YYYY-MM，按配置时区计算，避免 UTC 跨月误判 */
  getPreviousMonthPeriod(now = new Date(), timeZone = DEFAULT_TIMEZONE): string {
    const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit" }).formatToParts(now);
    let year = Number(parts.find(part => part.type === "year")?.value);
    let month = Number(parts.find(part => part.type === "month")?.value);
    if (!year || !month) {
      throw new Error("salary_notify_timezone_invalid");
    }
    if (month === 1) {
      year -= 1;
      month = 12;
    } else {
      month -= 1;
    }
    return `${year}-${String(month).padStart(2, "0")}`;
  }

  formatDateTime(now = new Date(), timeZone = DEFAULT_TIMEZONE): string {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23"
    }).formatToParts(now);
    const get = (type: Intl.DateTimeFormatPartTypes) => parts.find(part => part.type === type)?.value || "00";
    return `${get("year")}-${get("month")}-${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
  }

  private async buildStatus(userId: number): Promise<SalaryNotifyStatusDto> {
    const user = await this.userRep.findOne({
      where: { userId },
      select: ["userId", "salaryNotifyQuota"]
    });
    const quota = Number(user?.salaryNotifyQuota ?? 0);
    return {
      quota: quota > 0 ? 1 : 0,
      needSubscribe: quota < 1,
      templateId: this.getConfig().templateId
    };
  }

  private async findPendingUsers(lastPeriod: string): Promise<UserEntity[]> {
    return this.userRep
      .createQueryBuilder("user")
      .where("user.openid IS NOT NULL")
      .andWhere("user.openid != :emptyOpenid", { emptyOpenid: "" })
      .andWhere("user.salaryNotifyQuota > 0")
      .andWhere("(user.salaryNotifyLastPeriod IS NULL OR user.salaryNotifyLastPeriod != :lastPeriod)", { lastPeriod })
      .andWhere("user.delFlag = :delFlag", { delFlag: DelFlagEnum.NORMAL })
      .andWhere(qb => {
        const subQuery = qb
          .subQuery()
          .select("1")
          .from(SalaryVerifyHistoryEntity, "history")
          .where("history.userId = user.userId")
          .andWhere("history.historyType = :historyType")
          .andWhere("history.payPeriod = :lastPeriod")
          .andWhere("history.delFlag = :delFlag")
          .getQuery();
        return `NOT EXISTS ${subQuery}`;
      })
      .setParameter("historyType", SalaryHistoryTypeEnum.VERIFY)
      .getMany();
  }

  private toBoundedInt(value: unknown, fallback: number, min: number, max: number): number {
    const num = Number(value);
    if (!Number.isInteger(num) || num < min || num > max) {
      return fallback;
    }
    return num;
  }
}
