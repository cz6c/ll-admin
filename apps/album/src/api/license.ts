/**
 * 买断授权 API
 * 职责：本机 token 读写、机器码、调用公网 activate
 * 适用：首启激活页 / 路由守卫
 */
import { invoke } from "@tauri-apps/api/core";

/** 本机授权状态 */
export type LicenseState = {
  activated: boolean;
  machineId: string;
  tokenTail: string;
};

type ActivateApiResponse = {
  code: number;
  msg?: string;
  data?: { licenseToken?: string } | null;
};

/**
 * 解析授权服务根地址
 * @note 优先 VITE_LICENSE_API_BASE；否则用 VITE_BASE_URL（生产已是公网）
 */
export function resolveLicenseApiBase(): string {
  const dedicated = String(import.meta.env.VITE_LICENSE_API_BASE || "").trim();
  if (dedicated) return dedicated.replace(/\/$/, "");
  const base = String(import.meta.env.VITE_BASE_URL || "").trim();
  if (base.startsWith("http://") || base.startsWith("https://")) {
    return base.replace(/\/$/, "");
  }
  // 开发态相对 /api：Tauri 壳无 Vite 代理，回落本机 server
  return "http://localhost:6060";
}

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
 * 在线激活：上报激活码 + 机器码，成功则写本地 token
 * @returns 下发码
 */
export async function activateLicense(code: string, machineId: string): Promise<string> {
  const url = `${resolveLicenseApiBase()}/license/activate`;
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ code: code.trim(), machineId })
  });
  if (!response.ok) {
    throw new Error(`激活服务不可用（HTTP ${response.status}）`);
  }
  const body = (await response.json()) as ActivateApiResponse;
  if (body.code !== 200 || !body.data?.licenseToken) {
    throw new Error(body.msg || "激活失败");
  }
  const token = body.data.licenseToken;
  await saveLicenseToken(token);
  return token;
}
