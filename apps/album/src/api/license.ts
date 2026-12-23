/**
 * 买断授权 API
 * 职责：本机 token 状态、机器码、经 Rust 转发在线激活与启动校验
 * 适用：首启激活页 / 路由守卫 / 开发者入口显隐
 * @note 激活与校验 HTTP 不走 WebView fetch，避免 CORS/CSP/COEP
 */
import { invokeLogged as invoke } from "@/utils/diag";

/** 功能档位：普通买断 / 开发者隐藏入口 */
export type LicenseTier = "standard" | "developer";

/** 本机授权状态 */
export type LicenseState = {
  /** 是否允许进入业务页 */
  activated: boolean;
  machineId: string;
  tokenTail: string;
  /** 服务端关联用户 ID；尚未校验成功时可能为空 */
  userId: number | null;
  /** 本地仍留有下发码 */
  hasToken: boolean;
  /** 不能进入业务页时的说明 */
  blockReason: string;
  /** 功能档位；未激活或旧缓存缺省时为 standard */
  tier: LicenseTier;
};

/**
 * 读取本机授权状态（含启动校验 / 离线宽限）
 * @note 同一进程内会复用首次校验结果
 */
export function getLicenseState() {
  return invoke<LicenseState>("license_get_state");
}

/** 落盘服务端下发的唯一码 */
export function saveLicenseToken(token: string) {
  return invoke<void>("license_save_token", { token });
}

/** 清除本地下发码（回到激活页） */
export function clearLicenseToken() {
  return invoke<void>("license_clear_token");
}

/**
 * 在线激活：Rust 采集机器码、请求服务端并落盘
 * @param code 卖家发放的激活码
 * @returns 下发码
 */
export function activateLicense(code: string) {
  return invoke<string>("license_activate", { code: code.trim() });
}

/** 是否开发者档位（须已激活且 tier=developer） */
export function isDeveloperLicense(state: Pick<LicenseState, "activated" | "tier"> | null | undefined) {
  return !!state?.activated && state.tier === "developer";
}
