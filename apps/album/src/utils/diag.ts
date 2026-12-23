/**
 * 桌面端诊断日志入口
 * 职责：把前端关键事件写入 tauri-plugin-log 落盘文件；浏览器预览时回退 console
 * 适用：路由、invoke 失败、未捕获异常、设置页导出诊断包
 * @note 业务页不要直接 console；invoke 参数可能含密码，失败日志只记命令名
 */
import { invoke } from "@tauri-apps/api/core";
import { error as logError, info as logInfo, warn as logWarn } from "@tauri-apps/plugin-log";
import { isTauri } from "@/utils/tauri";

function formatUnknown(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}

function write(level: "info" | "warn" | "error", message: string) {
  if (!isTauri()) {
    if (level === "error") console.error(message);
    else if (level === "warn") console.warn(message);
    else console.info(message);
    return;
  }
  const send = level === "error" ? logError : level === "warn" ? logWarn : logInfo;
  void send(message).catch(() => {
    if (level === "error") console.error(message);
    else if (level === "warn") console.warn(message);
    else console.info(message);
  });
}

/** 诊断 info，写入本机轮转日志 */
export function diagInfo(message: string) {
  write("info", message);
}

/** 诊断 warn */
export function diagWarn(message: string) {
  write("warn", message);
}

/** 诊断 error */
export function diagError(message: string) {
  write("error", message);
}

/**
 * 带失败落盘的 Tauri invoke
 * @param cmd 命令名
 * @param args 参数；不会写入日志
 */
export async function invokeLogged<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  try {
    return await invoke<T>(cmd, args);
  } catch (err) {
    diagError(`ui invoke ${cmd} failed: ${formatUnknown(err)}`);
    throw err;
  }
}

/**
 * 注册前端未捕获异常与 Promise rejection，保证释放包也能进日志文件
 * @note 只装一次；sync-float 独立页同样调用
 */
export function installDiagGuards() {
  if (typeof window === "undefined") return;
  const flag = "__icloudsyncDiagGuards";
  const w = window as Window & { [flag]?: boolean };
  if (w[flag]) return;
  w[flag] = true;

  window.addEventListener("error", event => {
    diagError(`ui uncaught: ${event.message}`);
  });
  window.addEventListener("unhandledrejection", event => {
    diagError(`ui rejection: ${formatUnknown(event.reason)}`);
  });
}
