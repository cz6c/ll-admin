/**
 * 高清修复 Worker 消息协议
 * 职责：主线程 ↔ restoreInference.worker（与擦除协议分离）
 */

export type RestoreWorkerRequest =
  | {
      type: "load-model";
      requestId: string;
      modelId: string;
      modelData: ArrayBuffer;
      gpu?: boolean;
      tileSize?: number;
      preferredLayout?: "NCHW" | "NHWC";
      gpuProbeTimeoutMs?: number;
      wasmExecutionMode?: "sequential" | "parallel";
      warmup?: boolean;
    }
  | {
      type: "process";
      requestId: string;
      imageData: ImageData;
      width: number;
      height: number;
      scale: number;
      targetScale?: number;
      alpha?: Uint8ClampedArray;
    }
  | { type: "abort"; requestId?: string };

/** 单次超分统计（B0 验收 / 日志） */
export type RestoreRunStats = {
  tiles: number;
  ep: "webgpu" | "wasm";
  inferMs: number;
  cpuMs: number;
  wallMs: number;
};

export type RestoreWorkerEvent =
  | {
      type: "progress";
      requestId: string;
      progress: number;
      status: string;
      tile?: { done: number; total: number };
      stage?: "session" | "fallback";
    }
  | { type: "model-loaded"; requestId: string; modelId: string; gpu: boolean }
  | { type: "gpu-status"; requestId: string; active: boolean; reason?: string }
  | {
      type: "complete";
      requestId: string;
      result: Blob;
      width: number;
      height: number;
      stats: RestoreRunStats;
    }
  | { type: "error"; requestId: string; message: string }
  | { type: "aborted"; requestId: string };
