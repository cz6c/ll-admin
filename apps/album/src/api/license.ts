/**
 * 买断授权 API
 * 职责：本机 token 状态、机器码、经 Rust 转发在线激活
 * 适用：首启激活页 / 路由守卫
 * @note 激活 HTTP 不走 WebView fetch，避免 CORS/CSP/COEP
 */
import { invoke } from "@tauri-apps/api/core";

/** 本机授权状态 */
export type LicenseState = {
  activated: boolean;
  machineId: string;
  tokenTail: string;
};

/** 读取本机授权状态（含 machineId） */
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
