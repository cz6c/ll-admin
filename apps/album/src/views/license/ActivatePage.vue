<!--
  买断激活页
  职责：输入激活码 → 上报机器码 → 落盘下发码 → 进入相册
  主流程：读 machineId → POST /license/activate → save token → replace /album/gallery
-->
<script setup lang="ts">
import $feedback from "@/utils/feedback";
import { activateLicense, getLicenseState } from "@/api/license";
import { productConfig } from "@/config";
import { isTauri } from "@/utils/tauri";

defineOptions({ name: "LicenseActivate" });

const router = useRouter();
const code = ref("");
const machineId = ref("");
const submitting = ref(false);
const loading = ref(true);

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
  const trimmed = code.value.trim();
  if (!trimmed) {
    $feedback.message.warning("请输入激活码");
    return;
  }
  if (!machineId.value) {
    $feedback.message.error("机器码不可用，请重启应用后重试");
    return;
  }
  if (submitting.value) return;
  submitting.value = true;
  try {
    await activateLicense(trimmed, machineId.value);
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
  <div class="activate-page">
    <a-spin :spinning="loading">
      <div class="activate-card">
        <h1 class="activate-title">{{ productConfig.title || "云相册备份助手" }}</h1>
        <p class="activate-desc">请输入购买时获得的激活码完成授权（一机一码）</p>
        <a-form layout="vertical" @finish="onSubmit">
          <a-form-item label="激活码" required>
            <a-input
              v-model:value="code"
              size="large"
              placeholder="例如 ABCD-EFGH-IJKL-MNOP"
              allow-clear
              :disabled="submitting"
              @press-enter="onSubmit"
            />
          </a-form-item>
          <a-form-item label="本机机器码">
            <a-input :value="machineId" size="large" readonly />
          </a-form-item>
          <a-button type="primary" size="large" block :loading="submitting" html-type="submit">激活</a-button>
        </a-form>
      </div>
    </a-spin>
  </div>
</template>

<style scoped lang="scss">
.activate-page {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: var(--bg-color);
}

.activate-card {
  width: min(420px, 100%);
  padding: 28px 24px;
  border-radius: 12px;
  border: 1px solid var(--border-color);
  background: var(--fill-color);
}

.activate-title {
  margin: 0 0 8px;
  font-size: 22px;
  font-weight: 600;
  color: var(--color-text);
  text-align: center;
}

.activate-desc {
  margin: 0 0 24px;
  font-size: 13px;
  line-height: 1.5;
  color: var(--color-text-secondary);
  text-align: center;
}
</style>
