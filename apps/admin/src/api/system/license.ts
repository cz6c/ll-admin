import $http from "@/utils/request";
import type { GenerateLicenseDto, LicenseListResponse, ListLicenseDto } from "#/api/system/license";

// 查询激活码列表
export function listLicense(params: ListLicenseDto) {
  return $http.request<never, LicenseListResponse>({
    url: "/license/admin/list",
    method: "get",
    params
  });
}

// 批量生成激活码
export function generateLicense(data: GenerateLicenseDto) {
  return $http.request<GenerateLicenseDto, { codes: string[] }>({
    url: "/license/admin/generate",
    method: "post",
    data
  });
}

// 解绑/重置激活码
export function resetLicense(licenseId: number) {
  return $http.request({
    url: "/license/admin/reset",
    method: "post",
    data: { licenseId }
  });
}

// 吊销激活码
export function revokeLicense(licenseId: number) {
  return $http.request({
    url: "/license/admin/revoke",
    method: "post",
    data: { licenseId }
  });
}

// 修改激活码备注
export function updateLicenseRemark(data: { licenseId: number; remark?: string | null }) {
  return $http.request({
    url: "/license/admin/remark",
    method: "post",
    data
  });
}

// 修改激活码功能档位
export function updateLicenseTier(data: { licenseId: number; tier: "standard" | "developer" }) {
  return $http.request({
    url: "/license/admin/tier",
    method: "post",
    data
  });
}
