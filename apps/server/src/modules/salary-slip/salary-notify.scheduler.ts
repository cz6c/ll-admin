import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { SchedulerRegistry } from "@nestjs/schedule";
import { CronJob } from "cron";
import { SalaryNotifyService } from "./salary-notify.service";

const JOB_NAME = "salary-notify";

/**
 * 按配置动态注册月薪核对订阅提醒 Cron（默认每月 15 日 09:00，Asia/Shanghai）。
 * 改日期或小时只需改配置并重启；enabled=false 时仍注册但任务内不发送。
 */
@Injectable()
export class SalaryNotifyScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(SalaryNotifyScheduler.name);
  private running = false;

  constructor(
    private readonly schedulerRegistry: SchedulerRegistry,
    private readonly salaryNotifyService: SalaryNotifyService
  ) {}

  onModuleInit() {
    const config = this.salaryNotifyService.getConfig();
    const cronTime = `${config.minute} ${config.hour} ${config.dayOfMonth} * *`;
    const job = CronJob.from({
      cronTime,
      onTick: () => {
        void this.handleTick();
      },
      start: false,
      timeZone: config.timezone
    });
    this.schedulerRegistry.addCronJob(JOB_NAME, job as unknown as Parameters<SchedulerRegistry["addCronJob"]>[1]);
    job.start();
    this.logger.log(
      `salary notify cron registered: ${cronTime} tz=${config.timezone} enabled=${config.enabled}`
    );
  }

  onModuleDestroy() {
    if (this.schedulerRegistry.doesExist("cron", JOB_NAME)) {
      this.schedulerRegistry.deleteCronJob(JOB_NAME);
    }
  }

  private async handleTick() {
    if (this.running) {
      this.logger.warn("salary notify skipped: previous run still in progress");
      return;
    }
    this.running = true;
    try {
      await this.salaryNotifyService.dispatchMonthlyReminders();
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : "unknown_error";
      this.logger.error(`salary notify cron failed: ${message}`);
    } finally {
      this.running = false;
    }
  }
}
