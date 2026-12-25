<!--
  iCloud 下载 — Apple ID 登录面板（抽屉内嵌）
  职责：凭据、2FA、「记住我」；账号前提 tip；根域固定中国大陆（cn）；登录卡片在内容区居中
  主流程：密码直传 login 换 session；记住我按账号写钥匙串；accountBook 供 Apple ID 输入建议
  @note 面板回填只读 settings/钥匙串，不调 auth_state（探活见 hydrate / 写操作 ensure）
  @note 2FA 仅登录时推送一次；换码须点「重发验证码」，提交失败不自动再推
-->
<script setup lang="ts">
import {
  formatIcloudSyncError,
  getIcloudSyncRememberedPassword,
  getIcloudSyncSettings,
  listIcloudSyncAccountBook,
  loginIcloudSync,
  resendIcloudSync2fa,
  saveIcloudSyncRememberedPassword,
  saveIcloudSyncSettings,
  setIcloudSyncCredentials,
  submitIcloudSync2fa,
  touchIcloudSyncAccountBook,
  type IcloudSyncAccountBookEntry,
  type IcloudSyncLoginResult,
  type IcloudSyncSettings
} from "@/api/icloudSync";
import { isTauri } from "@/utils/tauri";
import $feedback from "@/utils/feedback";

defineOptions({ name: "IcloudSyncAuthPanel" });

/** 产品仅支持中国大陆 iCloud（icloud.com.cn） */
const ICLOUD_DOMAIN_CN = "cn" as const;

const props = defineProps<{
  /** 未登录时为 true，触发拉状态；keep-alive 切走不要改 false，否则 2FA 现场会被清掉 */
  active: boolean;
}>();

const emit = defineEmits<{
  /** accountChanged：本次登录变更了 Apple ID（旧下载任务不可续传） */
  loggedIn: [payload: { accountChanged: boolean }];
}>();

const loading = ref(false);
const loggingIn = ref(false);
const submitting2fa = ref(false);
const resending2fa = ref(false);
/** 重发冷却截止（ms）；防连点刷短信 */
const resendCooldownUntil = ref(0);
const need2fa = ref(false);
const twoFaCode = ref("");
const twoFaDeliveryMethod = ref("");
const twoFaDetail = ref("");

const appleId = ref("");
const password = ref("");
/** 「记住我」：仅勾选时登录成功后写钥匙串，下次打开回填 */
const rememberMe = ref(false);
const initialAppleId = ref("");
const pendingAccountChanged = ref(false);
/** 曾用 Apple ID（accountBook）；供 AutoComplete 建议 */
const accountBook = ref<IcloudSyncAccountBookEntry[]>([]);
const accountOptions = computed(() => accountBook.value.map(row => ({ value: row.appleId, label: row.appleId })));

const accountSwitchPending = computed(() => {
  const next = appleId.value.trim().toLowerCase();
  const prev = initialAppleId.value.trim().toLowerCase();
  return prev.length > 0 && next.length > 0 && prev !== next;
});

/** 将 sidecar 登录错误转为轻提示；pending 失效时退出 2FA 态 */
function applyAuthFailure(result: IcloudSyncLoginResult) {
  const code = result.errorCode?.trim() || "auth_failed";
  const detail = result.detail?.trim() ?? "";
  // 诊断落盘后 exceptionDetail 更完整；短 message 可能被截断
  const diagDetail = result.diagnostic?.exceptionDetail?.trim() || result.diagnostic?.exceptionType?.trim() || "";
  const rawForFormat = detail ? `${code}: ${detail}` : diagDetail ? `${code}: ${diagDetail}` : code;
  const message = formatIcloudSyncError(rawForFormat);
  $feedback.message.error(message);

  // 无 pending / session 失效：回到登录表单，避免用户对着失效 challenge 连点提交
  if (
    code === "session_expired" ||
    detail.includes("pending challenge") ||
    detail.includes("无 pending challenge") ||
    result.diagnostic?.hints?.includes("NO_PENDING_2FA")
  ) {
    resetTransient();
  }
}

function applyNeed2faResult(result: IcloudSyncLoginResult) {
  need2fa.value = true;
  twoFaDeliveryMethod.value = result.deliveryMethod?.trim() ?? "";
  // 投递方式推断不可靠（有短信能力仍常标成设备验证），文案用综合引导
  twoFaDetail.value = result.detail?.trim() || "请在手机上完成验证（设备弹窗点「允许」，或查收短信），再将 6 位验证码输入下方。需要新码时点「重发验证码」。";
  startCooldownTicker();
}

const canSubmit2fa = computed(() => need2fa.value && twoFaCode.value.trim().length > 0 && !submitting2fa.value);

/** 驱动重发冷却按钮可点（每秒刷新） */
const nowMs = ref(Date.now());
let cooldownTimer: ReturnType<typeof setInterval> | null = null;

function startCooldownTicker() {
  stopCooldownTicker();
  nowMs.value = Date.now();
  cooldownTimer = setInterval(() => {
    nowMs.value = Date.now();
  }, 1000);
}

function stopCooldownTicker() {
  if (cooldownTimer) {
    clearInterval(cooldownTimer);
    cooldownTimer = null;
  }
}

const canResend2fa = computed(
  () => need2fa.value && !loggingIn.value && !submitting2fa.value && !resending2fa.value && nowMs.value >= resendCooldownUntil.value
);

const canSubmitLogin = computed(() => appleId.value.trim().length > 0 && password.value.length > 0 && !loggingIn.value && !need2fa.value);

/**
 * 写入本次登录的 appleId 与「记住我」；根域恒为 cn（不含密码）
 * @note 换号时不带上一个账号的同步开关，由 Rust 保留目标账号原值
 */
async function persistLoginSettings() {
  const current = await getIcloudSyncSettings();
  const nextId = appleId.value.trim();
  const sameAccount = current.appleId.trim().toLowerCase() === nextId.toLowerCase();
  const next: IcloudSyncSettings = sameAccount
    ? {
        ...current,
        appleId: nextId,
        icloudDomain: ICLOUD_DOMAIN_CN,
        rememberPassword: rememberMe.value
      }
    : {
        appleId: nextId,
        icloudDomain: ICLOUD_DOMAIN_CN,
        rememberPassword: rememberMe.value,
        syncHiddenAlbum: false,
        syncSharedLibrary: false,
        syncSharedOnlyOwnContributions: false
      };
  await saveIcloudSyncSettings(next);
}

/**
 * 登录成功后写入名册账号行；记住我时才把密码写入该号钥匙串，未勾选则由 touch 删槽
 * @note 登录 SRP 本身不经钥匙串
 */
async function syncKeyringAfterSuccess() {
  const id = appleId.value.trim();
  await touchIcloudSyncAccountBook(id, rememberMe.value);
  if (rememberMe.value) {
    try {
      await saveIcloudSyncRememberedPassword(password.value, id);
    } catch (e) {
      // 登录已成功；钥匙串写入失败不阻断进入图库（避免 refresh/catalog 误判未登录）
      $feedback.message.warning(formatIcloudSyncError(e));
    }
  }
  password.value = "";
  await reloadAccountBook();
}

/** 选中某账号：同步「记住我」并按名册/keyring 回填密码 */
async function applyRememberedForAppleId(rawId: string) {
  const id = rawId.trim();
  if (!id) {
    rememberMe.value = false;
    password.value = "";
    return;
  }
  const entry = accountBook.value.find(row => row.appleId.trim().toLowerCase() === id.toLowerCase());
  if (entry) {
    rememberMe.value = !!entry.rememberPassword;
  } else {
    const settings = await getIcloudSyncSettings();
    rememberMe.value = !!settings.rememberPassword && settings.appleId.trim().toLowerCase() === id.toLowerCase();
  }
  if (rememberMe.value) {
    password.value = (await getIcloudSyncRememberedPassword(id))?.trim() || "";
  } else {
    password.value = "";
  }
}

async function onAccountSelect(value: string) {
  appleId.value = value;
  await applyRememberedForAppleId(value);
}

/** AutoComplete 模糊匹配已存 Apple ID */
function filterAccountOption(input: string, option: { value: string }) {
  const q = input.trim().toLowerCase();
  if (!q) return true;
  return option.value.toLowerCase().includes(q);
}

async function reloadAccountBook() {
  accountBook.value = await listIcloudSyncAccountBook();
}

async function loadState() {
  if (!isTauri()) return;
  loading.value = true;
  try {
    // 登录面板只读 settings / 钥匙串回填；不调 auth_state（避免开抽屉重复 probe）
    await reloadAccountBook();
    const settings = await getIcloudSyncSettings();
    appleId.value = settings.appleId || "";
    initialAppleId.value = appleId.value.trim();
    await applyRememberedForAppleId(appleId.value);
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    loading.value = false;
  }
}

function resetTransient() {
  need2fa.value = false;
  twoFaCode.value = "";
  twoFaDeliveryMethod.value = "";
  twoFaDetail.value = "";
  resendCooldownUntil.value = 0;
  stopCooldownTicker();
}

async function onLogin() {
  if (!canSubmitLogin.value) return;
  loggingIn.value = true;
  need2fa.value = false;
  try {
    // 先落 remember 开关，再换 session；密码只进 login 参数
    await persistLoginSettings();
    const accountChanged = await setIcloudSyncCredentials(appleId.value.trim());
    pendingAccountChanged.value = accountChanged;
    const result = await loginIcloudSync(password.value);
    if (result.status === "error") {
      applyAuthFailure(result);
      return;
    }
    if (result.status === "need_2fa") {
      applyNeed2faResult(result);
      // 登录路径已推送一次；冷却避免立刻连点重发
      resendCooldownUntil.value = Date.now() + 30_000;
      return;
    }
    $feedback.message.success(accountChanged ? "已切换 Apple ID 并登录成功" : "登录成功");
    initialAppleId.value = appleId.value.trim();
    await syncKeyringAfterSuccess();
    emit("loggedIn", { accountChanged });
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    loggingIn.value = false;
  }
}

async function onSubmit2fa() {
  const code = twoFaCode.value.trim();
  if (!code) {
    $feedback.message.warning("请输入 6 位验证码");
    return;
  }
  submitting2fa.value = true;
  try {
    const result = await submitIcloudSync2fa(code);
    if (result.status === "error") {
      applyAuthFailure(result);
      return;
    }
    if (result.status === "need_2fa") {
      applyNeed2faResult(result);
      $feedback.message.warning("仍需完成二次验证；需要新码请点「重发验证码」");
      return;
    }
    need2fa.value = false;
    twoFaCode.value = "";
    stopCooldownTicker();
    $feedback.message.success(pendingAccountChanged.value ? "已切换 Apple ID 并验证成功" : "验证成功，已登录");
    initialAppleId.value = appleId.value.trim();
    await syncKeyringAfterSuccess();
    emit("loggedIn", { accountChanged: pendingAccountChanged.value });
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    submitting2fa.value = false;
  }
}

/** 仅用户点击时重发；提交失败不会自动调用 */
async function onResend2fa() {
  if (!canResend2fa.value) return;
  resending2fa.value = true;
  try {
    const result = await resendIcloudSync2fa();
    if (result.status === "error") {
      applyAuthFailure(result);
      return;
    }
    resendCooldownUntil.value = Date.now() + 60_000;
    twoFaCode.value = "";
    $feedback.message.success("已重新发送验证码，请查收手机短信或设备弹窗");
  } catch (e) {
    $feedback.message.error(formatIcloudSyncError(e));
  } finally {
    resending2fa.value = false;
  }
}

watch(
  () => props.active,
  value => {
    if (value) {
      resetTransient();
      pendingAccountChanged.value = false;
      void loadState();
    }
  },
  { immediate: true }
);

onBeforeUnmount(() => {
  stopCooldownTicker();
});
</script>

<template>
  <a-spin :spinning="loading" class="auth-panel-spin">
    <div class="auth-panel">
      <a-alert v-if="accountSwitchPending" type="warning" show-icon class="mb-12px" message="即将切换 Apple ID，旧账号下载任务将无法续传" />

      <a-alert type="info" show-icon class="mb-12px" message="登录前请确认">
        <template #description>
          <ul class="prep-tips">
            <li>1. 仅支持中国大陆 Apple ID（icloud.com.cn）</li>
            <li>2. 已在浏览器打开 icloud.com.cn 完成 iCloud / 照片初始设置</li>
            <li>3. 已开启「网页访问 iCloud 数据」</li>
            <li>4. 已关闭 Advanced Data Protection（高级数据保护）</li>
          </ul>
        </template>
      </a-alert>

      <a-form layout="vertical" class="cred-form">
        <a-form-item label="Apple ID" class="form-item-tight">
          <a-auto-complete
            v-model:value="appleId"
            :options="accountOptions"
            :filter-option="filterAccountOption"
            placeholder="中国大陆 Apple ID"
            :disabled="need2fa || loggingIn || loading"
            @select="onAccountSelect"
          />
        </a-form-item>
        <a-form-item label="密码" class="form-item-tight">
          <a-input-password
            v-model:value="password"
            :placeholder="rememberMe ? '已记住时可自动填入' : 'Apple ID 密码'"
            autocomplete="current-password"
            :disabled="need2fa || loggingIn || loading"
            @keydown.enter="onLogin"
          />
        </a-form-item>
        <a-form-item class="form-item-tight remember-item">
          <a-checkbox v-model:checked="rememberMe" :disabled="need2fa || loggingIn || loading">记住我</a-checkbox>
        </a-form-item>

        <template v-if="need2fa">
          <a-form-item label="验证码" class="form-item-tight">
            <a-alert type="info" show-icon class="mb-8px" :message="twoFaDetail" />
            <a-input
              v-model:value="twoFaCode"
              placeholder="短信或设备上的 6 位数字"
              inputmode="numeric"
              :maxlength="6"
              autocomplete="one-time-code"
              @keydown.enter="onSubmit2fa"
            />
          </a-form-item>
        </template>
      </a-form>

      <div class="mt-12px auth-actions">
        <template v-if="need2fa">
          <a-button type="primary" class="w-full" :loading="submitting2fa" :disabled="!canSubmit2fa" @click="onSubmit2fa"> 提交验证码 </a-button>
          <a-button class="w-full" :loading="resending2fa" :disabled="!canResend2fa" @click="onResend2fa"> 重发验证码 </a-button>
        </template>
        <a-button v-else type="primary" class="w-full" :loading="loggingIn" :disabled="!canSubmitLogin || loading" @click="onLogin"> 登录 Apple ID </a-button>
      </div>
    </div>
  </a-spin>
</template>

<style scoped lang="scss">
.auth-panel-spin {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  height: 100%;
  overflow: auto;
}

.auth-panel-spin :deep(.ant-spin-container) {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 100%;
  min-height: 100%;
}

.auth-panel {
  width: 100%;
  max-width: 400px;
  margin: 0 auto;
  padding: 16px 0;
}

.prep-tips {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 1.55;
}

.cred-form {
  margin-bottom: 8px;

  :deep(.form-item-tight.ant-form-item) {
    margin-bottom: 12px;
  }
}

.remember-item {
  :deep(.ant-form-item-control-input-content) {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px;
  }
}

.auth-actions {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>
