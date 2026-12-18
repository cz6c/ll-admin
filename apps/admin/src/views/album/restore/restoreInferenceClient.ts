/**
 * 高清修复 Worker 主线程封装
 * 职责：Promise API、requestId、abort；结果 Blob（不回传 resultUrl）
 */
import type {
  RestoreRunStats,
  RestoreWorkerEvent,
  RestoreWorkerRequest
} from "./restoreProtocol";
import type { RestoreModelEntry } from "./models";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  onProgress?: (progress: number, status: string, tile?: { done: number; total: number }) => void;
};

export type RestoreProcessResult = {
  blob: Blob;
  width: number;
  height: number;
  stats: RestoreRunStats;
};

let singleton: RestoreInferenceClient | null = null;

function nextRequestId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

export function getRestoreInferenceClient(): RestoreInferenceClient {
  if (!singleton) singleton = new RestoreInferenceClient();
  return singleton;
}

export function resetRestoreInferenceClient(): void {
  singleton?.dispose();
  singleton = null;
}

export class RestoreInferenceClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<string, Pending>();
  private modelId: string | null = null;
  private modelGpu = false;
  private chain: Promise<unknown> = Promise.resolve();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL("./restoreInference.worker.ts", import.meta.url), {
      type: "module"
    });
    this.worker.onmessage = (e: MessageEvent<RestoreWorkerEvent>) => this.handleEvent(e.data);
    this.worker.onerror = ev => {
      const message = ev.message || "restore_worker_error";
      for (const [id, p] of this.pending) {
        p.reject(new Error(message));
        this.pending.delete(id);
      }
    };
    return this.worker;
  }

  private handleEvent(event: RestoreWorkerEvent): void {
    if (!event || typeof event !== "object") return;
    const pending = this.pending.get(event.requestId);

    if (event.type === "progress") {
      pending?.onProgress?.(event.progress, event.status, event.tile);
      return;
    }
    if (event.type === "gpu-status") {
      if (!event.active) this.modelGpu = false;
      return;
    }
    if (!pending) return;

    if (event.type === "model-loaded") {
      this.modelId = event.modelId;
      this.modelGpu = event.gpu;
      this.pending.delete(event.requestId);
      pending.resolve({ modelId: event.modelId, gpu: event.gpu });
      return;
    }
    if (event.type === "complete") {
      this.pending.delete(event.requestId);
      pending.resolve({
        blob: event.result,
        width: event.width,
        height: event.height,
        stats: event.stats
      } satisfies RestoreProcessResult);
      return;
    }
    if (event.type === "aborted") {
      this.pending.delete(event.requestId);
      pending.reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    if (event.type === "error") {
      this.pending.delete(event.requestId);
      pending.reject(new Error(event.message || "restore_error"));
    }
  }

  private post(request: RestoreWorkerRequest, transfer?: Transferable[]): void {
    const worker = this.ensureWorker();
    if (transfer?.length) worker.postMessage(request, transfer);
    else worker.postMessage(request);
  }

  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private waitFor<T>(
    requestId: string,
    onProgress?: Pending["onProgress"]
  ): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: v => resolve(v as T),
        reject,
        onProgress
      });
    });
  }

  /** 加载模型到 Restore Worker（transfer 字节） */
  loadModel(
    model: RestoreModelEntry,
    modelData: ArrayBuffer,
    options?: {
      gpu?: boolean;
      onProgress?: (status: string) => void;
    }
  ): Promise<{ modelId: string; gpu: boolean }> {
    return this.enqueue(async () => {
      if (this.modelId === model.id) {
        return { modelId: model.id, gpu: this.modelGpu };
      }
      const requestId = nextRequestId("sr-load");
      const wait = this.waitFor<{ modelId: string; gpu: boolean }>(requestId, (_p, status) =>
        options?.onProgress?.(status)
      );
      this.post(
        {
          type: "load-model",
          requestId,
          modelId: model.id,
          modelData,
          gpu: options?.gpu ?? true,
          tileSize: model.tileSize,
          preferredLayout: model.preferredLayout,
          gpuProbeTimeoutMs: model.gpuProbeTimeoutMs,
          wasmExecutionMode: model.wasmExecutionMode,
          warmup: true
        },
        [modelData]
      );
      return wait;
    });
  }

  get lastGpu(): boolean {
    return this.modelGpu;
  }

  /** 超分当前 ImageData；buffer 会被 transfer */
  process(
    imageData: ImageData,
    scale: number,
    options?: {
      targetScale?: number;
      alpha?: Uint8ClampedArray;
      onProgress?: Pending["onProgress"];
    }
  ): Promise<RestoreProcessResult> {
    return this.enqueue(async () => {
      if (!this.modelId) throw new Error("restore_model_not_loaded");
      const requestId = nextRequestId("sr-process");
      const transfer: Transferable[] = [imageData.data.buffer];
      if (options?.alpha) transfer.push(options.alpha.buffer);
      const wait = this.waitFor<RestoreProcessResult>(requestId, options?.onProgress);
      this.post(
        {
          type: "process",
          requestId,
          imageData,
          width: imageData.width,
          height: imageData.height,
          scale,
          targetScale: options?.targetScale,
          alpha: options?.alpha
        },
        transfer
      );
      return wait;
    });
  }

  abort(requestId?: string): void {
    if (!this.worker) return;
    this.post({ type: "abort", requestId });
  }

  dispose(): void {
    for (const [, p] of this.pending) {
      p.reject(new DOMException("Disposed", "AbortError"));
    }
    this.pending.clear();
    this.modelId = null;
    this.worker?.terminate();
    this.worker = null;
  }
}
