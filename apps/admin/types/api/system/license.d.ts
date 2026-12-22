import type { ListParams, ListResponse } from "#/api/index.d";

/** 激活码状态 */
export type LicenseStatus = "unused" | "activated" | "revoked";

export type LicenseTier = "standard" | "developer";

export type ListLicenseDto = ListParams & {
  code?: string;
  licenseStatus?: LicenseStatus;
  tier?: LicenseTier;
  remark?: string;
};

/** 列表项：服务端不返回下发码 licenseToken */
export type LicenseItemVo = {
  licenseId: number;
  code: string;
  licenseStatus: LicenseStatus;
  tier: LicenseTier;
  machineId: string | null;
  /** 激活时关联的用户 ID；未激活为空 */
  userId: number | null;
  activatedAt: string | null;
  remark: string | null;
  createTime: string;
};

export type LicenseListResponse = ListResponse<LicenseItemVo>;

export type GenerateLicenseDto = {
  count: number;
  remark?: string;
};