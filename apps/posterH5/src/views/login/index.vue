<script setup lang="ts">
/**
 * 海报 H5 登录页
 * 主流程：账号密码登录 / 注册（个人公众号无网页 OAuth，不走微信静默登录）
 */
import { onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { showLoadingToast, showToast, closeToast } from "vant";
import { fetchCaptchaImage } from "@/api/auth";
import { useAuthStore } from "@/stores/auth";

defineOptions({ name: "PosterLogin" });

const router = useRouter();
const route = useRoute();
const auth = useAuthStore();

const tab = ref<"login" | "register">("login");
const userName = ref("admin");
const password = ref("123456");
const captchaEnabled = ref(false);
/** 服务端返回的 SVG 字符串（非 base64 图片） */
const captchaImg = ref("");
/** 与服务端 Redis key 对齐；显式 string，避免 randomUUID 模板字面量与接口 uuid 赋值冲突 */
const captchaUuid = ref<string>(crypto.randomUUID());
const captchaCode = ref("");
const submitting = ref(false);

function toast(message: string) {
  showToast({ message, duration: 2200 });
}

function redirectAfterLogin() {
  const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "/home";
  router.replace(redirect || "/home");
}

async function loadCaptcha() {
  try {
    if (!captchaUuid.value) {
      captchaUuid.value = crypto.randomUUID();
    }
    const data = await fetchCaptchaImage(captchaUuid.value);
    captchaEnabled.value = Boolean(data.captchaEnabled);
    captchaImg.value = data.img || "";
    if (data.uuid) {
      captchaUuid.value = data.uuid;
    }
    captchaCode.value = "";
  } catch {
    captchaEnabled.value = false;
  }
}

async function onSubmitLogin() {
  if (!userName.value.trim() || !password.value) {
    toast("请输入账号和密码");
    return;
  }
  if (captchaEnabled.value && !captchaCode.value.trim()) {
    toast("请输入验证码");
    return;
  }
  submitting.value = true;
  showLoadingToast({ message: "登录中…", forbidClick: true, duration: 0 });
  try {
    await auth.login(userName.value.trim(), password.value, captchaEnabled.value ? { code: captchaCode.value.trim(), uuid: captchaUuid.value } : undefined);
    closeToast();
    redirectAfterLogin();
  } catch (e) {
    closeToast();
    toast(e instanceof Error ? e.message : "登录失败");
    await loadCaptcha();
  } finally {
    submitting.value = false;
  }
}

async function onSubmitRegister() {
  if (!userName.value.trim() || password.value.length < 5) {
    toast("账号必填，密码至少 5 位");
    return;
  }
  submitting.value = true;
  showLoadingToast({ message: "注册中…", forbidClick: true, duration: 0 });
  try {
    await auth.register(userName.value.trim(), password.value);
    await auth.login(userName.value.trim(), password.value);
    closeToast();
    redirectAfterLogin();
  } catch (e) {
    closeToast();
    toast(e instanceof Error ? e.message : "注册失败");
  } finally {
    submitting.value = false;
  }
}

onMounted(async () => {
  if (auth.isLoggedIn()) {
    redirectAfterLogin();
    return;
  }
  await loadCaptcha();
});
</script>

<template>
  <div class="login-page">
    <h1 class="brand">海报轻改</h1>
    <p class="sub">登录后管理你的设计</p>

    <van-tabs v-model:active="tab" shrink>
      <van-tab title="登录" name="login" />
      <van-tab title="注册" name="register" />
    </van-tabs>

    <div class="form">
      <van-field v-model="userName" label="账号" placeholder="用户名" autocomplete="username" center />
      <van-field v-model="password" type="password" label="密码" placeholder="密码" autocomplete="current-password" center />
      <van-field v-if="tab === 'login' && captchaEnabled" v-model="captchaCode" label="验证码" placeholder="计算结果" center>
        <template #button>
          <!-- createMath 返回 SVG HTML，与 admin 一致用 v-html -->
          <div v-if="captchaImg" class="captcha" role="button" aria-label="刷新验证码" @click="loadCaptcha" v-html="captchaImg" />
        </template>
      </van-field>

      <van-button v-if="tab === 'login'" type="primary" block round :loading="submitting" class="submit" @click="onSubmitLogin"> 登录 </van-button>
      <van-button v-else type="primary" block round :loading="submitting" class="submit" @click="onSubmitRegister"> 注册并登录 </van-button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.login-page {
  min-height: 100dvh;
  padding: 48px 20px 32px;
  background: #f7f8fa;
}

.brand {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  color: #323233;
}

.sub {
  margin: 8px 0 24px;
  color: #969799;
  font-size: 14px;
}

.form {
  margin-top: 12px;
  padding: 8px 0 0;
  overflow: hidden;
  border-radius: 12px;
  background: #fff;
}

.submit {
  margin: 16px 12px 20px;
  width: calc(100% - 24px);
}

.captcha {
  display: flex;
  align-items: center;
  height: 36px;
  cursor: pointer;

  :deep(svg) {
    height: 36px;
    width: auto;
  }
}
</style>
