<!--
  高清修复灯箱操作栏
  职责：模型/倍数 a-select（类 bg2x 富选项）+ 擦除栏同款操作；busy 时 loading+阶段文案；关灯箱中止
  适用：MediaViewer 修复态顶栏（替换缩放旋转条）
-->
<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from "vue";
import { hasCachedModel } from "./modelCache";
import { formatUserFacingError } from "@/utils/userError";
import { ensureRestoreModelBuffer } from "./modelDownloads";
import {
  DEFAULT_RESTORE_MODEL_ID,
  getRestoreModel,
  getRestoreModelGroups,
  listRestoreTargetScales,
  type RestoreModelEntry
} from "./models";
import { getRestoreInferenceClient } from "./restoreInferenceClient";
import type { RestoreRunStats } from "./restoreProtocol";

defineOptions({ name: "PhotoRestorePanel" });

const props = defineProps<{
  sourceBlob: Blob | null;
  busy: boolean;
  hasPreview: boolean;
}>();

const emit = defineEmits<{
  "update:busy": [value: boolean];
  complete: [payload: { blob: Blob; stats: RestoreRunStats; width: number; height: number }];
  tip: [message: string];
  save: [];
  redo: [];
  /** 退出修复态（非关灯箱） */
  exit: [];
}>();

type Phase = "idle" | "running" | "preview" | "error";

const modelGroups = getRestoreModelGroups();
const selectedModelId = ref(DEFAULT_RESTORE_MODEL_ID);
const selectedTargetScale = ref(getRestoreModel(DEFAULT_RESTORE_MODEL_ID).scale);
/** 已缓存模型 id；切换下拉时刷新 Tag */
const cachedIds = ref<Set<string>>(new Set());

const phase = ref<Phase>("idle");
const statusText = ref("");
const errorText = ref("");
let runGen = 0;
let tipShown = false;

const selectedModel = computed(() => getRestoreModel(selectedModelId.value));
const scaleOptions = computed(() => listRestoreTargetScales(selectedModel.value.scale));
const cached = computed(() => cachedIds.value.has(selectedModelId.value));

const primaryLabel = computed(() => {
  if (!cached.value) return `下载并修复（${selectedModel.value.sizeMB}MB）`;
  return "开始修复";
});

const canStart = computed(() => Boolean(props.sourceBlob) && !props.busy);
const selectsDisabled = computed(() => props.busy || phase.value === "running");

/**
 * 灯箱 z-index=1500，Select 默认挂 body 且 z≈1050 会落到罩层下，表现为「点了没反应」
 * 仍挂 body，但把下拉抬到灯箱之上（与灯箱内 Tooltip 1900 同量级）
 */
function getSelectPopupContainer(): HTMLElement {
  return document.body;
}

const selectDropdownStyle = { zIndex: 2000 };

/** 触发器短名，避免顶栏过宽 */
function triggerLabel(m: RestoreModelEntry): string {
  const name = m.name.length > 22 ? `${m.name.slice(0, 20)}…` : m.name;
  return name;
}

async function refreshCacheFlags() {
  const next = new Set<string>();
  await Promise.all(
    modelGroups.flatMap(g =>
      g.models.map(async m => {
        try {
          if (await hasCachedModel(m.id)) next.add(m.id);
        } catch {
          /* 缓存探测失败当未缓存 */
        }
      })
    )
  );
  cachedIds.value = next;
}

/** 换模型时倍数选项跟随原生 scale，并默认选中最大可用倍数 */
function onModelChange(id: string) {
  selectedModelId.value = String(id);
  const scales = listRestoreTargetScales(getRestoreModel(selectedModelId.value).scale);
  selectedTargetScale.value = scales[scales.length - 1] ?? 1;
}

watch(
  () => props.sourceBlob,
  () => {
    void refreshCacheFlags();
    if (!props.hasPreview) {
      phase.value = "idle";
      errorText.value = "";
      statusText.value = "";
    }
  },
  { immediate: true }
);

watch(
  () => props.hasPreview,
  v => {
    if (v) phase.value = "preview";
  }
);

onMounted(() => {
  void refreshCacheFlags();
});

function blobToImageData(source: Blob): Promise<ImageData> {
  return createImageBitmap(source).then(bitmap => {
    try {
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      if (!ctx) throw new Error("restore_canvas_unavailable");
      ctx.drawImage(bitmap, 0, 0);
      return ctx.getImageData(0, 0, bitmap.width, bitmap.height);
    } finally {
      bitmap.close();
    }
  });
}

async function startRestore() {
  if (!props.sourceBlob || props.busy) return;
  const model = selectedModel.value;
  const targetScale = selectedTargetScale.value;
  const gen = ++runGen;
  tipShown = false;
  emit("update:busy", true);
  errorText.value = "";
  phase.value = "running";
  statusText.value = cached.value ? "读取本地模型…" : "下载超分模型…";

  try {
    const ensured = await ensureRestoreModelBuffer(model.id, {
      onProgress: p => {
        if (gen !== runGen) return;
        statusText.value = `下载超分模型 ${p}%`;
      }
    });
    if (gen !== runGen) return;
    cachedIds.value = new Set(cachedIds.value).add(model.id);

    statusText.value = "加载超分模型…";
    const client = getRestoreInferenceClient();
    await client.loadModel(model, ensured.buffer, {
      gpu: true,
      onProgress: s => {
        if (gen !== runGen) return;
        statusText.value = s || "加载超分模型…";
      }
    });
    if (gen !== runGen) return;

    statusText.value = "准备图像…";
    const imageData = await blobToImageData(props.sourceBlob);
    if (gen !== runGen) return;

    const result = await client.process(imageData, model.scale, {
      targetScale,
      onProgress: (_p, status, tile) => {
        if (gen !== runGen) return;
        // tile 进度用百分比；其它阶段仍用 Worker 文案（下载/加载/回退）
        if (tile && tile.total > 0) {
          const pct = Math.min(100, Math.round(((tile.done + 1) / tile.total) * 100));
          statusText.value = `正在修复 ${pct}%`;
        } else {
          statusText.value = status || "正在修复…";
        }
        if (!tipShown && /CPU|回退|fallback/i.test(status)) {
          tipShown = true;
          emit("tip", "GPU 不可用，已改用 CPU（可能较慢）");
        }
      }
    });
    if (gen !== runGen) return;

    phase.value = "preview";
    statusText.value =
      result.stats.ep === "webgpu"
        ? `完成 · GPU · ${result.stats.wallMs}ms`
        : `完成 · CPU · ${result.stats.wallMs}ms`;
    emit("complete", {
      blob: result.blob,
      stats: result.stats,
      width: result.width,
      height: result.height
    });
  } catch (e) {
    if (gen !== runGen) return;
    if (e instanceof DOMException && e.name === "AbortError") {
      phase.value = "idle";
      statusText.value = "";
      return;
    }
    phase.value = "error";
    const raw = e instanceof Error ? e.message : String(e ?? "");
    errorText.value = /restore_model_|failed to fetch/i.test(raw) ? "修复模型未就绪，请检查网络后重试" : formatUserFacingError(e, "修复失败");
    statusText.value = "修复失败";
  } finally {
    if (gen === runGen) emit("update:busy", false);
  }
}

/** 关灯箱 / 卸载时中止推理 */
function abortIfRunning() {
  runGen += 1;
  getRestoreInferenceClient().abort();
  emit("update:busy", false);
}

onBeforeUnmount(() => {
  abortIfRunning();
});

defineExpose({ startRestore, abortIfRunning, refreshCacheFlag: refreshCacheFlags });
</script>

<template>
  <div class="restore-toolbar" @click.stop @dblclick.stop>
    <!-- 左：模型 + 倍数（busy 时禁用，仍可见当前选择） -->
    <div class="restore-toolbar__selects">
      <a-select
        v-model:value="selectedModelId"
        class="restore-toolbar__model"
        size="small"
        :disabled="selectsDisabled"
        :dropdown-match-select-width="360"
        popup-class-name="restore-model-dropdown"
        option-label-prop="label"
        :get-popup-container="getSelectPopupContainer"
        :dropdown-style="selectDropdownStyle"
        @change="onModelChange"
      >
        <a-select-opt-group v-for="g in modelGroups" :key="g.id" :label="g.label">
          <a-select-option
            v-for="m in g.models"
            :key="m.id"
            :value="m.id"
            :label="triggerLabel(m)"
          >
            <div class="restore-model-option">
              <div class="restore-model-option__title">
                <span class="restore-model-option__name">{{ m.name }}</span>
                <span class="restore-model-option__size">~{{ m.sizeMB }}MB</span>
              </div>
              <div class="restore-model-option__desc">{{ m.desc }}</div>
              <div class="restore-model-option__meta">
                <span>{{ m.scale }}x 放大</span>
                <a-tag v-if="cachedIds.has(m.id)" color="success" class="restore-model-option__tag">
                  已缓存
                </a-tag>
                <a-tag v-else class="restore-model-option__tag">未下载</a-tag>
              </div>
            </div>
          </a-select-option>
        </a-select-opt-group>
      </a-select>

      <a-select
        v-model:value="selectedTargetScale"
        class="restore-toolbar__scale"
        size="small"
        :disabled="selectsDisabled"
        popup-class-name="restore-scale-dropdown"
        :get-popup-container="getSelectPopupContainer"
        :dropdown-style="selectDropdownStyle"
      >
        <a-select-option v-for="s in scaleOptions" :key="s" :value="s">{{ s }}x 放大</a-select-option>
      </a-select>
    </div>

    <a-divider type="vertical" />

    <!-- 进行中：仅 loading + 阶段文案 -->
    <template v-if="busy || phase === 'running'">
      <a-spin size="small" class="restore-toolbar__spin" />
      <span class="restore-toolbar__status" :title="statusText">{{ statusText || "处理中…" }}</span>
    </template>

    <!-- 预览完成 -->
    <template v-else-if="hasPreview || phase === 'preview'">
      <span v-if="statusText" class="restore-toolbar__status restore-toolbar__status--done" :title="statusText">
        {{ statusText }}
      </span>
      <a-divider v-if="statusText" type="vertical" />
      <a-button type="primary" size="small" @click="emit('save')">另存</a-button>
      <a-button
        type="text"
        size="small"
        @click="
          emit('redo');
          startRestore();
        "
      >
        重做
      </a-button>
      <a-button type="text" size="small" @click="emit('exit')">退出</a-button>
    </template>

    <!-- 失败 -->
    <template v-else-if="phase === 'error'">
      <span class="restore-toolbar__status restore-toolbar__status--error" :title="errorText">
        {{ errorText || "修复失败" }}
      </span>
      <a-divider type="vertical" />
      <a-button type="primary" size="small" :disabled="!canStart" @click="startRestore">重试</a-button>
      <a-button type="text" size="small" @click="emit('exit')">退出</a-button>
    </template>

    <!-- 空闲 -->
    <template v-else>
      <a-button type="primary" size="small" :disabled="!canStart" @click="startRestore">
        {{ primaryLabel }}
      </a-button>
      <a-button type="text" size="small" @click="emit('exit')">退出</a-button>
    </template>
  </div>
</template>

<style scoped lang="scss">
.restore-toolbar {
  display: flex;
  align-items: center;
  gap: 4px;
  min-height: 36px;
  max-width: min(720px, 85vw);
  padding: 2px 6px;
  border-radius: 8px;
  background: var(--color-overlay-hover);
  backdrop-filter: blur(6px);
  color: var(--color-text-secondary);
  white-space: nowrap;

  :deep(.ant-btn) {
    color: var(--color-text-secondary);
    &:hover:not(:disabled) {
      color: var(--color-text-light-solid);
      background: var(--color-fill);
    }
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: transparent !important;
      border-color: transparent !important;
      opacity: 0.35;
      cursor: not-allowed;
    }
  }

  :deep(.ant-btn-primary) {
    color: var(--color-text-light-solid);
    &:disabled,
    &.ant-btn-disabled {
      color: var(--color-text-quaternary) !important;
      background: var(--color-fill-secondary) !important;
      border-color: transparent !important;
      opacity: 0.35;
    }
  }

  :deep(.ant-divider-vertical) {
    height: 1.1em;
    margin: 0 4px;
    border-color: var(--color-border-secondary);
  }

  :deep(.ant-select) {
    .ant-select-selector {
      background: var(--color-fill-secondary) !important;
      border-color: transparent !important;
      color: var(--color-text-light-solid);
      box-shadow: none !important;
    }
    .ant-select-selection-item {
      color: var(--color-text-light-solid);
    }
    .ant-select-arrow {
      color: var(--color-text-secondary);
    }
    &.ant-select-disabled .ant-select-selector {
      opacity: 0.55;
    }
  }
}

.restore-toolbar__selects {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-shrink: 0;
}

.restore-toolbar__model {
  width: 220px;
}

.restore-toolbar__scale {
  width: 96px;
}

.restore-toolbar__spin {
  margin: 0 4px 0 2px;
  :deep(.ant-spin-dot-item) {
    background-color: var(--color-text-light-solid);
  }
}

.restore-toolbar__status {
  flex: 1;
  min-width: 0;
  max-width: 220px;
  padding: 0 4px;
  font-size: 12px;
  color: var(--color-text-light-solid);
  overflow: hidden;
  text-overflow: ellipsis;
}

.restore-toolbar__status--done {
  opacity: 0.85;
}

.restore-toolbar__status--error {
  color: var(--color-error, #ff7875);
}
</style>

<!-- 下拉挂 body，需非 scoped -->
<style lang="scss">
.restore-model-dropdown {
  .ant-select-item-option-grouped {
    padding-inline-start: 12px;
  }

  .ant-select-item-option-content {
    white-space: normal;
  }

  .ant-select-item-option-selected {
    .restore-model-option__name {
      font-weight: 600;
    }
  }
}

.restore-model-option {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 4px 0;
  line-height: 1.35;
}

.restore-model-option__title {
  display: flex;
  align-items: baseline;
  gap: 8px;
}

.restore-model-option__name {
  font-size: 13px;
  color: var(--color-text);
}

.restore-model-option__size {
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.restore-model-option__desc {
  font-size: 12px;
  color: var(--color-text-secondary);
  white-space: normal;
}

.restore-model-option__meta {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  color: var(--color-text-tertiary);
}

.restore-model-option__tag {
  margin: 0;
  line-height: 18px;
  font-size: 11px;
}

.restore-scale-dropdown {
  .ant-select-item-option-selected:not(.ant-select-item-option-disabled) {
    font-weight: 600;
  }
}
</style>
