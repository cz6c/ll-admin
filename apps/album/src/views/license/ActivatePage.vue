<!--
  买断激活页
  职责：输入激活码 → Rust 上报机器码并落盘下发码 → 进入相册
  主流程：读 machineId 展示 → invoke license_activate → replace /album/gallery
  门面：首次打开的品牌页，近黑底 + 现有 logo，表单仍只做激活
-->
<script setup lang="ts">
import $feedback from "@/utils/feedback";
import { activateLicense, getLicenseState } from "@/api/license";
import { productConfig } from "@/config";
import { isTauri } from "@/utils/tauri";
import logo from "@/assets/images/logo.png";

defineOptions({ name: "LicenseActivate" });

const router = useRouter();
const machineId = ref("");
const submitting = ref(false);
const loading = ref(true);
const formRef = ref();
const form = reactive({
  code: ""
});
const rules = reactive({
  code: [{ required: true, message: "请输入激活码", trigger: "blur" }]
});

onMounted(async () => {
  if (!isTauri()) {
    loading.value = false;
    $feedback.message.warning("请在桌面客户端中激活");
    return;
  }
  try {
    const state = await getLicenseState();
    if (state.activated) {
      await router.replace("/album/gallery");
      return;
    }
    machineId.value = state.machineId;
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "读取机器码失败");
  } finally {
    loading.value = false;
  }
});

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
    await router.replace("/album/gallery");
  } catch (e) {
    $feedback.message.error(e instanceof Error ? e.message : String(e) || "激活失败");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div>
    <a-spin :spinning="loading" wrapperClassName="activate-page">
      <div class="activate-shell">
        <div class="activate-brand">
          <img class="activate-logo" :src="logo" width="56" height="56" alt="" />
          <h1 class="activate-title">{{ productConfig.title || "云相册备份助手" }}</h1>
          <p class="activate-lead">把 iCloud 照片备份到本机</p>
        </div>
        <div class="activate-card">
          <p class="activate-desc">请输入购买时获得的激活码完成授权（一机一码）</p>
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
          </a-form>
        </div>
      </div>
    </a-spin>
  </div>
</template>

<style scoped lang="scss">
.activate-page {
  height: 100vh;
  width: 100vw;
  display: flex;
  align-items: center;
  justify-content: center;
  /* 首次门面与壳层同为近黑，蓝只留给激活按钮 */
  background: var(--fill-color);
}

.activate-shell {
  display: flex;
  flex-direction: column;
  align-items: center;
  width: min(440px, calc(100vw - 48px));
  gap: 24px;
}

.activate-brand {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  text-align: center;
}

.activate-logo {
  display: block;
  width: 56px;
  height: 56px;
  border-radius: 12px;
}

.activate-title {
  margin: 8px 0 0;
  font-size: 24px;
  font-weight: 600;
  line-height: 1.3;
  color: var(--color-text);
}

.activate-lead {
  margin: 0;
  font-size: 14px;
  line-height: 1.5;
  color: var(--color-text-secondary);
}

.activate-card {
  width: 100%;
  padding: 24px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  /* 卡片须高于近黑页面，用浮层灰托起 */
  background: var(--color-bg-elevated);
}

.activate-desc {
  margin: 0 0 16px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-text-secondary);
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
