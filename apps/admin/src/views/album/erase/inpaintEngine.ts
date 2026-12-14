/**
 * 相册擦除推理引擎契约
 * 职责：统一 WASM / 未来 Rust 推理入口，调用方只依赖本接口
 * 适用：MediaViewer 擦除态；二期用 RustInpaintEngine 替换实现即可
 */

/** 擦除进度文案（UI loading） */
export type InpaintProgress = (message: string) => void;

/** 单次擦除结果 */
export interface InpaintResult {
  /** PNG/JPEG data URL，供预览 */
  dataUrl: string;
  width: number;
  height: number;
  /** 便于落盘的二进制（优先 JPEG） */
  blob: Blob;
}

/**
 * 擦除引擎：输入原图 Blob + 与显示层同尺寸的笔迹 ImageData（alpha>0 为涂抹）
 */
export interface InpaintEngine {
  erase(
    source: Blob,
    hostMask: ImageData,
    onProgress?: InpaintProgress
  ): Promise<InpaintResult>;
}

/** 当前活动引擎；二期切换为 Rust 实现时只改这里 */
let activeEngine: InpaintEngine | null = null;

/**
 * 获取擦除引擎（懒加载 WASM 实现）
 */
export async function getInpaintEngine(): Promise<InpaintEngine> {
  if (activeEngine) return activeEngine;
  const { createWasmOnnxInpaintEngine } = await import("./wasmOnnxInpaintEngine");
  activeEngine = createWasmOnnxInpaintEngine();
  return activeEngine;
}

/**
 * 测试或二期注入用：替换活动引擎
 */
export function setInpaintEngine(engine: InpaintEngine | null) {
  activeEngine = engine;
}
