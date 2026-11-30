/**
 * 薪资历史 API（测算 calc / 核对 verify 共表）
 * 路径前缀 /salary-slip/history，对接 Nest salary-slip 模块
 */
import { http } from '@/http/http'

/** 历史类型：月薪核对 / 年薪测算 */
export type SalaryHistoryType = 'verify' | 'calc'

/**
 * 年终奖计税方式（仅 calc）
 * - none：不计年终奖税
 * - separate：年终奖单独计税
 * - merge：并入综合所得
 */
export type YearEndTaxMode = 'none' | 'separate' | 'merge'

/** 历史列表/写入/详情接口返回的单条记录 */
export interface SalaryVerifyHistoryItem {
  id: number
  historyType: SalaryHistoryType
  /** verify 为 YYYY-MM；calc 恒为 null */
  payPeriod: string | null
  preTaxMonthly: number
  ssPersonalAmount: number
  hfPersonalAmount: number
  /**
   * 其他扣款（缺勤等）：只影响实发，不进累计预扣
   */
  otherDeductionAmount: number
  specialDeductionMonthly: number
  /** verify 必有；calc 侧一般为 0 */
  personalIncomeTax: number
  /** calc 有值；verify 为 null */
  yearEndTaxMode: YearEndTaxMode | null
  yearEndBonus: number
  /** verify 必有；calc 侧一般为 0 */
  postTaxMonthly: number
  /** 用户确认后的反推申报应发；未确认为 null */
  inferredPreTax?: number | null
  /** under 少报 / over 多报 */
  reportBias?: 'under' | 'over' | null
  /** 是否用反推应发参与后续累计 */
  useInferredForCumulative?: boolean
  updateTime: string
}

/** 详情：单条；仅核对时带 relatedVerifyList */
export interface SalaryHistoryDetail {
  item: SalaryVerifyHistoryItem
  /** 仅 verify：同年核对记录（含当前） */
  relatedVerifyList?: SalaryVerifyHistoryItem[]
}

/** 新增或按业务键/id 更新历史；字段随 historyType 校验 */
export interface UpsertSalaryVerifyHistoryPayload {
  /** 传入则按 id 更新（重新测算 / 重新核对） */
  id?: number
  /** 默认 verify */
  historyType?: SalaryHistoryType
  /** verify 必填 YYYY-MM */
  payPeriod?: string
  preTaxMonthly: number
  ssPersonalAmount: number
  hfPersonalAmount: number
  specialDeductionMonthly: number
  /** 其他扣款（缺勤等，可选，默认 0） */
  otherDeductionAmount?: number
  /** verify 必填 */
  personalIncomeTax?: number
  /** calc 必填 */
  yearEndTaxMode?: YearEndTaxMode
  yearEndBonus?: number
  /** verify 必填 */
  postTaxMonthly?: number
  /** 反推申报应发；传 null 清空；不传则服务端保留原值 */
  inferredPreTax?: number | null
  reportBias?: 'under' | 'over' | null
  useInferredForCumulative?: boolean
}

const HISTORY_BASE = '/salary-slip/history'

/**
 * 写入历史：无 id 时 verify 按月 upsert、calc 新增；有 id 时按 id 更新
 */
export function upsertSalaryVerifyHistory(data: UpsertSalaryVerifyHistoryPayload) {
  return http.post<SalaryVerifyHistoryItem>(`${HISTORY_BASE}/upsert`, data)
}

/**
 * 拉取当前用户历史列表
 * @param params.keyword 匹配 payPeriod / 税前月薪（服务端 LIKE）
 * @param params.historyType 不传则返回两类
 */
export function getSalaryVerifyHistoryList(params?: { keyword?: string, historyType?: SalaryHistoryType }) {
  return http.get<SalaryVerifyHistoryItem[]>(`${HISTORY_BASE}/list`, params)
}

/**
 * 历史详情；仅 verify 带 relatedVerifyList（同年核对记录）
 * @param id 服务端数字 id
 */
export function getSalaryHistoryDetail(id: number) {
  return http.get<SalaryHistoryDetail>(`${HISTORY_BASE}/detail/${id}`)
}

/** 软删单条历史（delFlag）；路径参数与 Nest `history/delete/:id` 对齐 */
export function deleteSalaryVerifyHistory(id: number) {
  return http.post(`${HISTORY_BASE}/delete/${id}`)
}

/** 月薪核对一次性订阅提醒状态 */
export interface SalaryNotifyStatus {
  quota: number
  needSubscribe: boolean
  templateId: string
}

/** 拉取订阅状态；templateId 供 requestSubscribeMessage 使用，前端勿写死 */
export function getSalaryNotifyStatus() {
  return http.get<SalaryNotifyStatus>('/salary-slip/notify/status')
}

/** 上报订阅授权结果；accepted=true 时服务端将 quota 置为 1（不累加） */
export function reportSalaryNotifySubscribe(data: { accepted: boolean }) {
  return http.post<SalaryNotifyStatus>('/salary-slip/notify/subscribe', data)
}
