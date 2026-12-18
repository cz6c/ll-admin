/**
 * 相册推理 Worker 主线程封装
 * 职责：Promise API、requestId、abort、Transferable 传图/模型；统一收回 Blob（不回传 resultUrl）
 * 适用：擦除引擎 Worker 路径（超分另见 restoreInferenceClient）
 */
import { INPAINT_MODEL_ID, type WorkerEvent, type WorkerRequest } from "../restore/workerProtocol";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (reason?: unknown) => void;
  onProgress?: (progress: number, status: string) => void;
};

let singleton: AlbumInferenceClient | null = null;

function nextRequestId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * 获取相册推理 client（懒创建 Worker；单例）
 */
export function getAlbumInferenceClient(): AlbumInferenceClient {
  if (!singleton) singleton = new AlbumInferenceClient();
  return singleton;
}

/** 测试或回退时销毁单例 */
export function resetAlbumInferenceClient(): void {
  singleton?.dispose();
  singleton = null;
}

/**
 * 主线程侧相册推理客户端
 */
export class AlbumInferenceClient {
  private worker: Worker | null = null;
  private readonly pending = new Map<string, Pending>();
  private modelLoaded = false;
  private modelGpu = false;
  private chain: Promise<unknown> = Promise.resolve();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    this.worker = new Worker(new URL("./albumInference.worker.ts", import.meta.url), {
      type: "module"
    });
    this.worker.onmessage = (e: MessageEvent<WorkerEvent>) => {
      this.handleEvent(e.data);
    };
    this.worker.onerror = ev => {
      const message = ev.message || "album_inference_worker_error";
      for (const [id, p] of this.pending) {
        p.reject(new Error(message));
        this.pending.delete(id);
      }
    };
    return this.worker;
  }

  private handleEvent(event: WorkerEvent): void {
    if (!event || typeof event !== "object") return;
    const pending = this.pending.get(event.requestId);

    if (event.type === "progress") {
      pending?.onProgress?.(event.progress, event.status);
      return;
    }
    if (event.type === "gpu-status") {
      // 轻提示由调用方决定；此处只更新内部 gpu 标记
      if (!event.active) this.modelGpu = false;
      return;
    }
    if (!pending) return;

    if (event.type === "model-loaded") {
      this.modelLoaded = true;
      this.modelGpu = event.gpu;
      this.pending.delete(event.requestId);
      pending.resolve({ modelId: event.modelId, gpu: event.gpu });
      return;
    }
    if (event.type === "complete") {
      this.pending.delete(event.requestId);
      pending.resolve(event.result);
      return;
    }
    if (event.type === "aborted") {
      this.pending.delete(event.requestId);
      pending.reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    if (event.type === "error") {
      this.pending.delete(event.requestId);
      pending.reject(new Error(event.message || "album_inference_error"));
    }
  }

  private post(request: WorkerRequest, transfer?: Transferable[]): void {
    const worker = this.ensureWorker();
    if (transfer?.length) {
      worker.postMessage(request, transfer);
    } else {
      worker.postMessage(request);
    }
  }

  /**
   * 串行化请求：C2 同一时刻只跑一个 job
   */
  private enqueue<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.then(
      () => undefined,
      () => undefined
    );
    return next;
  }

  private waitFor<T>(requestId: string, onProgress?: (progress: number, status: string) => void): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      this.pending.set(requestId, {
        resolve: value => resolve(value as T),
        reject,
        onProgress
      });
    });
  }

  /**
   * 加载 MI-GAN 模型到 Worker（transfer 模型字节，主线程侧 buffer 会 detach）
   */
  loadInpaintModel(modelData: ArrayBuffer, options?: { gpu?: boolean; onProgress?: (status: string) => void }): Promise<{ modelId: string; gpu: boolean }> {
    return this.enqueue(async () => {
      if (this.modelLoaded) {
        return { modelId: INPAINT_MODEL_ID, gpu: this.modelGpu };
      }
      const requestId = nextRequestId("inpaint-load");
      const wait = this.waitFor<{ modelId: string; gpu: boolean }>(requestId, (_p, status) => options?.onProgress?.(status));
      this.post(
        {
          type: "inpaint-load",
          requestId,
          modelData,
          gpu: options?.gpu ?? true
        },
        [modelData]
      );
      return wait;
    });
  }

  /**
   * 执行擦除；image/mask 的 buffer 会被 transfer
   * @returns JPEG Blob
   */
  inpaint(image: ImageData, mask: ImageData, onProgress?: (status: string) => void): Promise<Blob> {
    return this.enqueue(async () => {
      if (!this.modelLoaded) {
        throw new Error("migan_model_not_loaded");
      }
      const requestId = nextRequestId("inpaint-process");
      const wait = this.waitFor<Blob>(requestId, (_p, status) => onProgress?.(status));
      this.post(
        {
          type: "inpaint-process",
          requestId,
          image,
          mask
        },
        [image.data.buffer, mask.data.buffer]
      );
      return wait;
    });
  }

  /** 取消当前（或指定）请求 */
  abort(requestId?: string): void {
    if (!this.worker) return;
    this.post({ type: "abort", requestId });
  }

  /** 销毁 Worker 与挂起请求 */
  dispose(): void {
    for (const [, p] of this.pending) {
      p.reject(new DOMException("Disposed", "AbortError"));
    }
    this.pending.clear();
    this.modelLoaded = false;
    this.worker?.terminate();
    this.worker = null;
  }
}
