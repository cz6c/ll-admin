/**
 * 诊断包 Tauri 命令
 * 职责：导出脱敏 zip、打开本机日志目录
 * 适用：设置 → 诊断（仅 CS）
 */
import { invokeLogged } from "@/utils/diag";

/**
 * 把诊断包写到用户选定路径
 * @param destPath 系统保存对话框返回的 .zip 绝对路径
 * @returns 实际写出路径
 */
export function exportDiagPackage(destPath: string) {
  return invokeLogged<string>("diag_export", { destPath });
}

/** 用资源管理器打开 app_log_dir */
export function openDiagLogDir() {
  return invokeLogged<void>("diag_open_log_dir");
}
