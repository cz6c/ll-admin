<!--
  买断激活页
  职责：输入激活码 → Rust 上报机器码并落盘下发码 → 进入相册
  主流程：读 machineId 展示 → invoke license_activate → replace /album/icloud
  启动校验失败或宽限过期时展示 blockReason，可联网后重试读取状态
  门面：方案 A 左品牌右激活；无系统标题栏，本页自带拖拽与窗口控制
-->
<script setup lang="ts">
import { getCurrentWindow } from "@tauri-apps/api/window";
import $feedback from "@/utils/feedback";
import { activateLicense, getLicenseState } from "@/api/license";
import { productConfig } from "@/config";
import { isTauri } from "@/utils/tauri";
import logo from "@/assets/images/logo.png";

defineOptions({ name: "LicenseActivate" });

const router = useRouter();
const machineId = ref("");
const blockReason = ref("");
const hasToken = ref(false);
const submitting = ref(false);
const loading = ref(true);
const formRef = ref();
const form = reactive({
  code: ""
});
const rules = reactive({
  code: [{ required: true, message: "请输入激活码", trigger: "blur" as const }]
});

/**
 * 读取授权状态；已通过则进相册，否则展示机器码与拦截原因
 * @param force true 时跳过进程缓存，供联网后手动重试
 */
async function loadLicenseState(force = false) {
  const state = await getLicenseState(force);
  if (state.activated) {
    await router.replace("/album/icloud");
    return;
  }
  machineId.value = state.machineId;
  blockReason.value = state.blockReason || "";
  hasToken.value = state.hasToken;
}

onMounted(async () => {
  if (!isTauri()) {
    loading.value = false;
    $feedback.message.warning("请在桌面客户端中激活");
    return;
  }
  try {
    await loadLicenseState();
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "读取机器码失败");
  } finally {
    loading.value = false;
  }
});

/** 宽限过期或启动校验失败后，跳过缓存再向授权服务校验一次 */
async function onRetryVerify() {
  loading.value = true;
  try {
    await loadLicenseState(true);
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "授权校验失败");
  } finally {
    loading.value = false;
  }
}

async function onSubmit() {
  await formRef.value.validate();
  if (!machineId.value) {
    $feedback.message.error("机器码不可用，请重启应用后重试");
    return;
  }
  if (submitting.value) return;
  submitting.value = true;
  try {
    await activateLicense(form.code.trim());
    $feedback.message.success("激活成功");
    await router.replace("/album/icloud");
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "激活失败");
  } finally {
    submitting.value = false;
  }
}

/** 激活页无顶栏，空白区拖动窗口 */
async function onDragRegionMouseDown(e: MouseEvent) {
  if (e.button !== 0 || !isTauri()) return;
  try {
    await getCurrentWindow().startDragging();
  } catch {
    /* Web 预览无 window API 时忽略 */
  }
}

async function onMinimize() {
  try {
    await getCurrentWindow().minimize();
  } catch {
    /* ignore */
  }
}

async function onClose() {
  try {
    await getCurrentWindow().close();
  } catch {
    /* ignore */
  }
}
</script>

<template>
  <div class="activate-page">
    <header class="activate-chrome">
      <div class="activate-drag" title="拖动窗口" @mousedown="onDragRegionMouseDown" />
      <div class="activate-win">
        <button type="button" class="activate-win-btn" title="最小化" aria-label="最小化" @click="onMinimize">
          <CcIconifyIcon icon="ant-design:minus-outlined" width="16px" height="16px" />
        </button>
        <button type="button" class="activate-win-btn activate-win-btn--close" title="关闭" aria-label="关闭" @click="onClose">
          <CcIconifyIcon icon="ant-design:close-outlined" width="16px" height="16px" />
        </button>
      </div>
    </header>

    <a-spin :spinning="loading" wrapperClassName="activate-spin">
      <div class="activate-shell">
        <div class="activate-brand">
          <div class="activate-logo-wrap">
            <img class="activate-logo" :src="logo" width="96" height="96" alt="" />
          </div>
          <h1 class="activate-title">{{ productConfig.title || "云相册备份助手" }}</h1>
          <p class="activate-lead">轻松备份 · 安全管理</p>
        </div>

        <div class="activate-card">
          <p class="activate-desc">请输入购买时获得的激活码完成授权（一机一码）</p>
          <p v-if="blockReason" class="activate-block">{{ blockReason }}</p>
          <a-form ref="formRef" :model="form" :rules="rules" layout="vertical">
            <a-form-item label="激活码" name="code">
              <a-input
                v-model:value="form.code"
                size="large"
                placeholder="例如 ABCD-EFGH-IJKL-MNOP"
                allow-clear
                :disabled="submitting"
                autocomplete="off"
                @keydown.enter="onSubmit"
              />
            </a-form-item>
            <a-form-item label="本机机器码">
              <p class="activate-machine">{{ machineId || "—" }}</p>
            </a-form-item>
            <a-button type="primary" size="large" block :loading="submitting" @click="onSubmit">激活</a-button>
            <a-button v-if="hasToken" class="activate-retry" size="large" block :disabled="submitting" @click="onRetryVerify">重新校验授权</a-button>
          </a-form>
        </div>
      </div>
    </a-spin>
  </div>
</template>

<style scoped lang="scss">
.activate-page {
  position: relative;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: radial-gradient(ellipse 58% 50% at 30% 50%, var(--color-primary-bg) 18%, transparent 70%), var(--fill-color);
}

.activate-chrome {
  position: absolute;
  top: 0;
  right: 0;
  left: 0;
  z-index: 2;
  display: flex;
  align-items: stretch;
  height: 40px;
}

.activate-drag {
  flex: 1;
}

.activate-win {
  display: flex;
}

.activate-win-btn {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 40px;
  height: 40px;
  border: 0;
  background: transparent;
  color: var(--color-text-secondary);
  cursor: pointer;

  &:hover {
    background: var(--color-overlay-hover);
    color: var(--color-text);
  }
}

.activate-win-btn--close:hover {
  background: var(--cs-win-close);
  color: var(--color-text-light-solid);
}

.activate-spin {
  height: 100%;

  :deep(.ant-spin-container) {
    display: flex;
    align-items: center;
    justify-content: center;
    height: 100%;
  }
}

.activate-shell {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  gap: 80px;
}

.activate-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 500px;
}

.activate-logo-wrap {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 112px;
  height: 112px;
  margin-bottom: 24px;
  border-radius: 24px;
  background: var(--color-bg-elevated);
}

.activate-logo {
  display: block;
  width: 96px;
  height: 96px;
  border-radius: 20px;
}

.activate-title {
  font-size: 32px;
  font-weight: 600;
  color: var(--color-text);
}

.activate-lead {
  margin: 8px 0 0;
  font-size: 16px;
  color: var(--color-text-secondary);
}

.activate-card {
  flex-shrink: 0;
  width: 400px;
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: var(--color-bg-elevated);
}

.activate-desc {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.activate-block {
  margin: -8px 0 16px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-error);
}

.activate-retry {
  margin-top: 8px;
}

.activate-machine {
  margin: 0;
  padding: 8px 12px;
  border-radius: 8px;
  background: var(--color-fill-tertiary);
  color: var(--color-text);
  font-family: var(--font-family-mono);
  font-size: 13px;
  line-height: 1.5;
  word-break: break-all;
}
</style>
