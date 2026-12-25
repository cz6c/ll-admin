/**
 * 相册 CS 用户可见错误文案
 * 职责：把 invoke / 前端异常收成中文提示，拦截 Python、协议码、fetch 等原始异常
 * 适用：登录以外的相册 toast、设置、激活页；iCloud 业务错误仍优先走 formatIcloudSyncError
 */

/** 是否含中文（本产品用户文案约定） */
function hasChinese(text: string): boolean {
  return /[\u4e00-\u9fff]/.test(text);
}

/**
 * 是否像未翻译的技术原文
 * @note 无中文的英文失败句、机读码、异常类型名都视为技术原文
 */
export function looksTechnicalErrorText(text: string): boolean {
  const raw = text.trim();
  if (!raw) return false;
  const lower = raw.toLowerCase();
  if (
    /keyerror|traceback|pyicloud|typeerror|valueerror|serviceerrors|exception|os error|errno/i.test(raw) ||
    /^(restore_model_|migan_model_|migan_)/i.test(raw) ||
    /failed to fetch|networkerror|load failed/i.test(lower)
  ) {
    return true;
  }
  return !hasChinese(raw);
}

/**
 * 将未知错误转为用户可读文案
 * @param fallback 原文不可展示时的中文兜底
 */
export function formatUserFacingError(err: unknown, fallback: string): string {
  const raw = typeof err === "string" ? err : err instanceof Error ? err.message : String(err ?? "");
  const text = raw.trim();
  if (!text) return fallback;
  if (looksTechnicalErrorText(text)) return fallback;
  return text;
}
