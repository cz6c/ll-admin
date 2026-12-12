/// <reference types="vite/client" />
/// <reference types="unocss" />

interface ImportMetaEnv {
  readonly VITE_BASE_URL: string
  readonly VITE_PROXY_TARGET?: string
  /** 覆盖默认 public/models/migan-pipeline-v2.onnx */
  readonly VITE_MIGAN_MODEL_URL?: string
  /** 微信 H5 网页授权公众号 appId */
  readonly VITE_WECHAT_APP_ID?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}

declare module "*.vue" {
  import type { DefineComponent } from "vue"
  const component: DefineComponent<object, object, unknown>
  export default component
}

/**
 * onnxruntime-web 的 package exports 未正确露出 types，导致 vue-tsc 解析失败
 * 这里用最小声明满足本包推理封装
 */
declare module "onnxruntime-web" {
  export class Tensor {
    constructor(type: string, data: Uint8Array | Float32Array | number[], dims: number[])
    readonly data: Uint8Array | Float32Array | number[]
  }

  export interface InferenceSession {
    readonly inputNames: string[]
    readonly outputNames: string[]
    run(feeds: Record<string, Tensor>): Promise<Record<string, Tensor>>
  }

  export namespace InferenceSession {
    function create(
      model: ArrayBuffer | Uint8Array | string,
      options?: { executionProviders?: string[] }
    ): Promise<InferenceSession>
  }

  export const env: {
    wasm: {
      wasmPaths?: string
      numThreads?: number
      simd?: boolean
      proxy?: boolean
    }
  }
}
