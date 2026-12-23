/**
 * 相册 onnxruntime-web 公共运行时
 * 职责：wasm 路径、numThreads、WebGPU 探测、session 创建/warmup/释放、GPU lost 监视
 * 适用：albumInference.worker / restoreInference.worker（各进程各自 configure）
 * @note S1：numThreads=1，不上 COEP
 * @note wasm 按需远程加载、不打进安装包（两个 wasm 共 36.6MB）；jsep 仅 WebGPU EP 时才加载
 */
import * as ort from "onnxruntime-web";

// 须与 package.json onnxruntime-web 版本一致；VITE_ORT_WASM_BASE 可覆盖为自托管地址
const ORT_WASM_VERSION = "1.21.0";
const ORT_WASM_FILES = {
  simd: "ort-wasm-simd-threaded.wasm",
  jsep: "ort-wasm-simd-threaded.jsep.wasm"
} as const;

/** wasm 目录 URL：默认 npmmirror 直链（国内可达性好），可被 VITE_ORT_WASM_BASE 覆盖 */
function resolveOrtWasmBase(): string {
  const configured = String(import.meta.env.VITE_ORT_WASM_BASE || "").trim();
  if (configured) {
    return configured.endsWith("/") ? configured : `${configured}/`;
  }
  return `https://registry.npmmirror.com/onnxruntime-web/${ORT_WASM_VERSION}/files/dist/`;
}

type GpuDeviceLike = { lost: Promise<{ reason?: string }> };
type GpuAdapterLike = { requestDevice(): Promise<GpuDeviceLike> };

let envConfigured = false;
/** 适配器探测缓存；失败不缓存，允许下次重试 */
let adapterProbe: Promise<GpuAdapterLike | null> | null = null;
let gpuDevice: GpuDeviceLike | null = null;
let deviceMonitorStarted = false;

export type CreateOrtSessionOptions = {
  gpu: boolean;
  /** 阶段 B Real-ESRGAN 可选；1.21 不支持时调用方勿传 */
  preferredLayout?: "NCHW" | "NHWC";
  wasmExecutionMode?: "sequential" | "parallel";
};

/**
 * 按是否跨源隔离决定 WASM 线程数
 * 未隔离必须为 1；隔离后可用多线程（S3 credentialless / S2 require-corp）
 */
export function resolveAlbumOrtNumThreads(): number {
  const isolated =
    typeof globalThis !== "undefined" &&
    Boolean((globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated);
  if (!isolated) return 1;
  const cores =
    typeof navigator !== "undefined" && navigator.hardwareConcurrency
      ? navigator.hardwareConcurrency
      : 2;
  return Math.max(1, cores - 1);
}

/**
 * 配置 ort.wasm：本地打包路径；线程数随 crossOriginIsolated
 * 幂等；Worker 与主线程各自进程内调用一次即可
 */
export function configureAlbumOrtEnv(options?: { numThreads?: number }): void {
  if (envConfigured) return;
  envConfigured = true;
  const numThreads = options?.numThreads ?? resolveAlbumOrtNumThreads();
  ort.env.wasm.numThreads = numThreads;
  ort.env.wasm.initTimeout = 30_000;
  const base = resolveOrtWasmBase();
  ort.env.wasm.wasmPaths = {
    [ORT_WASM_FILES.simd]: `${base}${ORT_WASM_FILES.simd}`,
    [ORT_WASM_FILES.jsep]: `${base}${ORT_WASM_FILES.jsep}`
  };
  console.info(
    `[albumOrtEnv] numThreads=${numThreads} isolated=${Boolean(
      (globalThis as { crossOriginIsolated?: boolean }).crossOriginIsolated
    )} wasmBase=${base}`
  );
}

/** 重置适配器缓存（GPU lost 后重建前调用） */
export function resetWebGpuAdapterProbe(): void {
  adapterProbe = null;
  gpuDevice = null;
  deviceMonitorStarted = false;
}

/**
 * 探测 WebGPU 适配器；无 GPU / 非安全上下文返回 null
 */
export async function probeWebGpuAdapter(): Promise<GpuAdapterLike | null> {
  if (adapterProbe) return adapterProbe;
  adapterProbe = (async () => {
    try {
      const gpu = (
        navigator as unknown as {
          gpu?: {
            requestAdapter(options?: { powerPreference?: "low-power" | "high-performance" }): Promise<GpuAdapterLike | null>;
          };
        }
      ).gpu;
      if (!gpu) return null;
      // ORT 自选设备；high-performance 提示避免核显
      (ort.env as unknown as { webgpu?: { powerPreference?: string } }).webgpu = {
        ...((ort.env as unknown as { webgpu?: object }).webgpu || {}),
        powerPreference: "high-performance"
      };
      const adapter = await gpu.requestAdapter({
        powerPreference: "high-performance"
      });
      return adapter;
    } catch {
      return null;
    }
  })();
  return adapterProbe;
}

/**
 * 监视 GPU device lost；丢失时回调，由上层 release + 重建 WASM session
 * ORT 不会在运行中自动从 webgpu 切到 wasm
 */
export function watchGpuDeviceLoss(adapter: GpuAdapterLike, onLost: (reason: string) => void): void {
  if (deviceMonitorStarted) return;
  deviceMonitorStarted = true;
  void (async () => {
    try {
      if (!gpuDevice) {
        gpuDevice = await adapter.requestDevice();
      }
      const info = await gpuDevice.lost;
      onLost(info?.reason || "gpu_device_lost");
      resetWebGpuAdapterProbe();
    } catch (error) {
      onLost(String(error || "gpu_device_lost"));
      resetWebGpuAdapterProbe();
    }
  })();
}

/**
 * 创建 InferenceSession
 * @param source 模型字节或 URL
 * @param options.gpu true 时仅挂 webgpu EP（失败由调用方降级再调一次）
 */
export async function createOrtSession(source: string | ArrayBuffer | Uint8Array, options: CreateOrtSessionOptions): Promise<ort.InferenceSession> {
  configureAlbumOrtEnv();
  const { gpu, preferredLayout, wasmExecutionMode } = options;
  const executionProviders: ort.InferenceSession.SessionOptions["executionProviders"] =
    gpu && preferredLayout ? [{ name: "webgpu", preferredLayout }] : gpu ? ["webgpu"] : ["wasm"];
  const sessionOptions: ort.InferenceSession.SessionOptions = {
    executionProviders,
    graphOptimizationLevel: "all",
    preferredOutputLocation: "cpu",
    executionMode: gpu ? "sequential" : wasmExecutionMode
  };
  if (typeof source === "string") {
    return ort.InferenceSession.create(source, sessionOptions);
  }
  const model = source instanceof Uint8Array ? source : new Uint8Array(source);
  return ort.InferenceSession.create(model, sessionOptions);
}

/**
 * 空跑一次以编译 kernel / 分配 arena，避免首张真实推理叠加冷启动
 * @note 输入名/dtype 由调用方按模型约定传入；失败应吞掉，不阻断加载
 */
export async function warmupOrtSession(session: ort.InferenceSession, feeds: Record<string, ort.Tensor>): Promise<void> {
  await session.run(feeds);
}

/** 释放 session；忽略已释放错误 */
export async function releaseOrtSession(session: ort.InferenceSession | null): Promise<void> {
  if (!session) return;
  try {
    await session.release();
  } catch {
    /* session 可能已失效 */
  }
}
