/**
 * 高清修复超分模型注册表
 * 职责：约定 5 模型（砍动漫）；字段对齐 bg2x；供面板双下拉与 Worker 共用
 */

export type RestoreModelEntry = {
  id: string;
  name: string;
  /** 分组 id（下拉 OptGroup） */
  group: string;
  /** 分组展示名 */
  groupLabel: string;
  /** 一行简介（下拉副文案） */
  desc: string;
  /** 主下载源 */
  url: string;
  fallbackUrls?: string[];
  /** 模型原生放大倍率（推理 scale）；目标倍数 ≤ 此值 */
  scale: number;
  sizeMB: number;
  tileSize?: number;
  gpuProbeTimeoutMs?: number;
  preferredLayout?: "NCHW" | "NHWC";
  wasmExecutionMode?: "sequential" | "parallel";
};

const HF = "https://huggingface.co";
const HF_MIRROR = "https://hf-mirror.com";
const MS = "https://www.modelscope.cn/models";

/** 默认：体积小、速度快 */
export const DEFAULT_RESTORE_MODEL_ID = "realesr-general-x4v3";

/**
 * 阶段 B 约定 5 模型（砍动漫）：
 * general / x4plus / Swin2SR realworld·compressed·lightweight
 * URL：CS 优先 hf-mirror，官方 HF + ModelScope 兜底（与 bg2x 同源）
 */
export const RESTORE_MODELS: RestoreModelEntry[] = [
  {
    id: DEFAULT_RESTORE_MODEL_ID,
    name: "Real-ESRGAN General x4v3",
    group: "real-esrgan",
    groupLabel: "REAL-ESRGAN 通用系列",
    desc: "紧凑通用 4x，速度与画质均衡，默认推荐",
    url: `${HF_MIRROR}/Heliosoph/realesrgan-onnx/resolve/main/realesr-general-x4v3.onnx`,
    fallbackUrls: [
      `${HF}/Heliosoph/realesrgan-onnx/resolve/main/realesr-general-x4v3.onnx`,
      `${MS}/ctan0ctan0/realesrgan-onnx/resolve/master/realesr-general-x4v3.onnx?view=false`
    ],
    scale: 4,
    sizeMB: 4.9,
    tileSize: 512,
    // bg2x：WebGPU 末节点可能卡死不抛错
    gpuProbeTimeoutMs: 20_000,
    wasmExecutionMode: "parallel"
  },
  {
    id: "real-esrgan-x4plus",
    name: "Real-ESRGAN x4plus",
    group: "real-esrgan",
    groupLabel: "REAL-ESRGAN 通用系列",
    desc: "真实照片与纹理主力，体积较大、画质更强",
    url: `${HF_MIRROR}/SceneWorks/real-esrgan-onnx/resolve/main/real_esrgan_x4.onnx`,
    fallbackUrls: [
      `${HF}/SceneWorks/real-esrgan-onnx/resolve/main/real_esrgan_x4.onnx`,
      `${MS}/starwhisper9/Real-ESRGAN-onnx/resolve/master/RealESRGAN_x4plus.onnx?view=false`
    ],
    scale: 4,
    sizeMB: 67,
    // bg2x：卷积图 WebGPU 用 NHWC 更稳；不支持时 Worker 侧降级
    preferredLayout: "NHWC"
  },
  {
    id: "swin2sr-realworld-x4",
    name: "Swin2SR RealWorld x4",
    group: "swin2sr",
    groupLabel: "SWIN2SR 系列",
    desc: "老照片噪点 / BSRGAN 类退化，偏保真",
    url: `${HF_MIRROR}/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/main/onnx/model.onnx`,
    fallbackUrls: [
      `${HF}/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/main/onnx/model.onnx`,
      `${MS}/Xenova/swin2SR-realworld-sr-x4-64-bsrgan-psnr/resolve/master/onnx/model.onnx?view=false`
    ],
    scale: 4,
    sizeMB: 53
  },
  {
    id: "swin2sr-compressed-x4",
    name: "Swin2SR Compressed x4",
    group: "swin2sr",
    groupLabel: "SWIN2SR 系列",
    desc: "高压缩 JPEG，抑制块状伪影",
    url: `${HF_MIRROR}/Xenova/swin2SR-compressed-sr-x4-48/resolve/main/onnx/model.onnx`,
    fallbackUrls: [
      `${HF}/Xenova/swin2SR-compressed-sr-x4-48/resolve/main/onnx/model.onnx`,
      `${MS}/Xenova/swin2SR-compressed-sr-x4-48/resolve/master/onnx/model.onnx?view=false`
    ],
    scale: 4,
    sizeMB: 55
  },
  {
    id: "swin2sr-lightweight-x2",
    name: "Swin2SR Lightweight x2",
    group: "swin2sr",
    groupLabel: "SWIN2SR 系列",
    desc: "2x 保真，减轻老照片过度锐化",
    url: `${HF_MIRROR}/Xenova/swin2SR-lightweight-x2-64/resolve/main/onnx/model.onnx`,
    fallbackUrls: [
      `${HF}/Xenova/swin2SR-lightweight-x2-64/resolve/main/onnx/model.onnx`,
      `${MS}/Xenova/swin2SR-lightweight-x2-64/resolve/master/onnx/model.onnx?view=false`
    ],
    scale: 2,
    sizeMB: 8.1
  }
];

/**
 * 按分组聚合，供 a-select OptGroup
 */
export function getRestoreModelGroups(): { id: string; label: string; models: RestoreModelEntry[] }[] {
  const map = new Map<string, { id: string; label: string; models: RestoreModelEntry[] }>();
  for (const m of RESTORE_MODELS) {
    let g = map.get(m.group);
    if (!g) {
      g = { id: m.group, label: m.groupLabel, models: [] };
      map.set(m.group, g);
    }
    g.models.push(m);
  }
  return [...map.values()];
}

export function getRestoreModel(id: string = DEFAULT_RESTORE_MODEL_ID): RestoreModelEntry {
  const hit = RESTORE_MODELS.find(m => m.id === id);
  if (!hit) throw new Error(`restore_model_unknown:${id}`);
  return hit;
}

/**
 * 可选目标放大倍数：原生 scale 的正约数（含 1 与自身），对齐 bg2x targetScale
 * @example scale=4 → [1,2,4]；scale=2 → [1,2]
 */
export function listRestoreTargetScales(nativeScale: number): number[] {
  if (!Number.isFinite(nativeScale) || nativeScale < 1) return [1];
  const out: number[] = [];
  for (let s = 1; s <= nativeScale; s++) {
    if (nativeScale % s === 0) out.push(s);
  }
  return out.length ? out : [Math.max(1, Math.round(nativeScale))];
}
