/**
 * iCloud 列表拍摄时间筛选
 * 职责：按 captureAt / sortKey 判断是否早于选定日（不含当天）
 * 适用：抽屉工具栏 a-date-picker；未选日期时调用方不过滤
 */
import { dateUtil } from "@llcz/common";
import type { IcloudSyncSyncAssetRow } from "@/api/icloudSync";

/**
 * 列表参考时间（ms）
 * @returns 无法解析时 null，筛选开启时该项不进入结果
 */
export function icloudCaptureReferenceMs(row: Pick<IcloudSyncSyncAssetRow, "captureAt" | "sortKey">): number | null {
  const capture = row.captureAt?.trim();
  if (capture) {
    const d = dateUtil(capture);
    if (d.isValid()) return d.valueOf();
  }
  const sort = row.sortKey?.trim();
  if (sort) {
    const d = dateUtil(sort);
    if (d.isValid()) return d.valueOf();
  }
  return null;
}

/**
 * 是否早于截止日期当天 00:00（不含当天）
 * @param cutoffDayMs 选定日任意时刻；内部收到当天起始
 */
export function isIcloudCaptureBeforeDay(row: Pick<IcloudSyncSyncAssetRow, "captureAt" | "sortKey">, cutoffDayMs: number): boolean {
  const t = icloudCaptureReferenceMs(row);
  if (t == null) return false;
  const cutoff = dateUtil(cutoffDayMs).startOf("day").valueOf();
  return t < cutoff;
}
