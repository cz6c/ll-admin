/**
 * 试驾打分展示格式化
 * 职责：列表/详情总分文案、列表副标题截断；总分以接口 totalScore 为准，缺失时六维均分回退
 */
import type { DriveScoreRecord } from '@/api/driveScore'
import { DRIVE_SCORE_DIMENSIONS } from '@/constants/driveScoreDimensions'

/**
 * 总分展示：整星无小数，半分档保留一位
 */
export function formatDriveScoreTotal(score: number): string {
  if (!(score > 0))
    return '—'
  return Number.isInteger(score) ? String(score) : score.toFixed(1)
}

/**
 * 列表用总分：优先接口 totalScore，否则六维齐全时本地均分
 */
export function resolveDriveScoreTotal(item: DriveScoreRecord): number {
  const fromApi = Number(item.totalScore)
  if (fromApi > 0)
    return fromApi
  const scores = DRIVE_SCORE_DIMENSIONS.map(dim => Number(item[dim.scoreKey] || 0))
  const allValid = scores.every(s => s >= 0.5 && s <= 5)
  if (!allValid)
    return 0
  const sum = scores.reduce((total, s) => total + s, 0)
  return Math.round((sum / scores.length) * 10) / 10
}

/** 列表右侧总分文案（wd-cell 用 value 属性，小程序不认 #value 插槽） */
export function driveScoreListTotalValue(item: DriveScoreRecord): string {
  const n = formatDriveScoreTotal(resolveDriveScoreTotal(item))
  return n === '—' ? n : `${n} 分`
}

/** 列表副标题：完整展示备注，无备注时用占位文案 */
export function driveScoreListSubtitle(item: DriveScoreRecord): string {
  const text = String(item.remark || '').trim()
  return text || '--'
}
