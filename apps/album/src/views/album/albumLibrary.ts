/**
 * 相册来源图库键与展示
 * 职责：origin + originAccount 归一化、来源文案与同步角标判断
 * 适用：宫格同步角标、来源文案；键与 media.origin + origin_account 一致
 */

export const LOCAL_ORIGIN = "local";
export const LOCAL_ACCOUNT = "_local";

/** 图库唯一键；与 media.origin + origin_account 语义一致 */
export type AlbumLibraryKey = { origin: string; originAccount: string };

/**
 * 归一化图库键：trim 后 origin 与 originAccount 均为空则视为本地图库
 * @param file 含可选 origin / originAccount 的媒体或片段
 */
export function normalizeLibraryKey(file: {
  origin?: string;
  originAccount?: string;
}): AlbumLibraryKey {
  const origin = file.origin?.trim() ?? "";
  const originAccount = file.originAccount?.trim() ?? "";
  if (!origin && !originAccount) {
    return { origin: LOCAL_ORIGIN, originAccount: LOCAL_ACCOUNT };
  }
  return { origin, originAccount };
}

/**
 * 图库来源展示文案
 * @note local + _local →「本地」；icloud / qzone 用固定前缀，其余 `${origin} · ${account}`
 */
export function libraryLabel(key: AlbumLibraryKey): string {
  const normalized = normalizeLibraryKey(key);
  if (normalized.origin === LOCAL_ORIGIN && normalized.originAccount === LOCAL_ACCOUNT) {
    return "本地";
  }
  if (normalized.origin === "icloud") {
    return `iCloud · ${normalized.originAccount}`;
  }
  if (normalized.origin === "qzone") {
    return `QQ 空间 · ${normalized.originAccount}`;
  }
  return `${normalized.origin} · ${normalized.originAccount}`;
}

/**
 * 是否为同步入库来源（非本地图库）
 * @note 宫格右上角同步角标：icloud/qzone 等为 true；local/_local 为 false
 */
export function isSyncedLibrarySource(file: {
  origin?: string;
  originAccount?: string;
}): boolean {
  const key = normalizeLibraryKey(file);
  return !(key.origin === LOCAL_ORIGIN && key.originAccount === LOCAL_ACCOUNT);
}
