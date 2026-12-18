/**
 * 相册擦除 Worker 消息协议（仅 inpaint）
 * 职责：主线程 ↔ albumInference.worker
 * @note 高清修复用 restoreProtocol.ts，不共用本文件
 */

export type WorkerRequest =
  | {
      type: "inpaint-load";
      requestId: string;
      modelData: ArrayBuffer;
      gpu?: boolean;
    }
  | {
      type: "inpaint-process";
      requestId: string;
      image: ImageData;
      mask: ImageData;
    }
  | { type: "abort"; requestId?: string };

export type WorkerEvent =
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
  | { type: "complete"; requestId: string; result: Blob }
  | { type: "error"; requestId: string; message: string }
  | { type: "aborted"; requestId: string };

export const INPAINT_MODEL_ID = "migan-pipeline-v2";
