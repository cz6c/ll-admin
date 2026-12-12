<script setup lang="ts">
/**
 * 海报 H5 登录页
 * 主流程：微信内优先 oauth 静默登录；否则账号密码 / 注册
 */
import { onMounted, ref } from "vue"
import { useRoute, useRouter } from "vue-router"
import { showLoadingToast, showToast, closeToast } from "vant"
import { fetchCaptchaImage } from "@/api/auth"
import { useAuthStore } from "@/stores/auth"
import { isWechatBrowser, redirectWechatOauth, takeOauthCodeFromUrl } from "@/utils/wechat"

defineOptions({ name: "PosterLogin" })

const router = useRouter()
const route = useRoute()
const auth = useAuthStore()

const tab = ref<"login" | "register">("login")
const userName = ref("")
const password = ref("")
const captchaEnabled = ref(false)
const captchaImg = ref("")
const captchaUuid = ref("")
const captchaCode = ref("")
const submitting = ref(false)
const wechatTrying = ref(false)

const wxAppId = (import.meta.env.VITE_WECHAT_APP_ID as string | undefined)?.trim() || ""

function toast(message: string) {
  showToast({ message, duration: 2200 })
}

function redirectAfterLogin() {
  const redirect = typeof route.query.redirect === "string" ? route.query.redirect : "/home"
  router.replace(redirect || "/home")
}

async function loadCaptcha() {
  try {
    const data = await fetchCaptchaImage()
    captchaEnabled.value = Boolean(data.captchaEnabled)
    captchaImg.value = data.img || ""
    captchaUuid.value = data.uuid || ""
    captchaCode.value = ""
  } catch {
    captchaEnabled.value = false
  }
}

async function onSubmitLogin() {
  if (!userName.value.trim() || !password.value) {
    toast("请输入账号和密码")
    return
  }
  if (captchaEnabled.value && !captchaCode.value.trim()) {
    toast("请输入验证码")
    return
  }
  submitting.value = true
  showLoadingToast({ message: "登录中…", forbidClick: true, duration: 0 })
  try {
    await auth.login(
      userName.value.trim(),
      password.value,
      captchaEnabled.value ? { code: captchaCode.value.trim(), uuid: captchaUuid.value } : undefined
    )
    closeToast()
    redirectAfterLogin()
  } catch (e) {
    closeToast()
    toast(e instanceof Error ? e.message : "登录失败")
    await loadCaptcha()
  } finally {
    submitting.value = false
  }
}

async function onSubmitRegister() {
  if (!userName.value.trim() || password.value.length < 5) {
    toast("账号必填，密码至少 5 位")
    return
  }
  submitting.value = true
  showLoadingToast({ message: "注册中…", forbidClick: true, duration: 0 })
  try {
    await auth.register(userName.value.trim(), password.value)
    await auth.login(userName.value.trim(), password.value)
    closeToast()
    redirectAfterLogin()
  } catch (e) {
    closeToast()
    toast(e instanceof Error ? e.message : "注册失败")
  } finally {
    submitting.value = false
  }
}

async function tryWechatLogin() {
  if (!isWechatBrowser()) return
  const code = takeOauthCodeFromUrl()
  if (code) {
    wechatTrying.value = true
    showLoadingToast({ message: "微信登录中…", forbidClick: true, duration: 0 })
    try {
      await auth.loginByWechat(code, "h5")
      closeToast()
      redirectAfterLogin()
    } catch (e) {
      closeToast()
      toast(e instanceof Error ? e.message : "微信登录失败，请用账号登录")
    } finally {
      wechatTrying.value = false
    }
    return
  }
  // 已配置公众号 appId 且尚无 token 时跳转静默授权
  if (wxAppId && !auth.isLoggedIn()) {
    redirectWechatOauth(wxAppId)
  }
}

onMounted(async () => {
  if (auth.isLoggedIn()) {
    redirectAfterLogin()
    return
  }
  await loadCaptcha()
  await tryWechatLogin()
})
</script>

<template>
  <div class="login-page">
    <h1 class="brand">海报轻改</h1>
    <p class="sub">登录后管理你的设计</p>

    <div v-if="wechatTrying" class="hint">正在通过微信登录…</div>

    <van-tabs v-model:active="tab" shrink>
      <van-tab title="登录" name="login" />
      <van-tab title="注册" name="register" />
    </van-tabs>

    <div class="form">
      <van-field v-model="userName" label="账号" placeholder="用户名" autocomplete="username" />
      <van-field
        v-model="password"
        type="password"
        label="密码"
        placeholder="密码"
        autocomplete="current-password"
      />
      <van-field
        v-if="tab === 'login' && captchaEnabled"
        v-model="captchaCode"
        label="验证码"
        placeholder="验证码"
      >
        <template #button>
          <img
            v-if="captchaImg"
            class="captcha"
            :src="captchaImg.startsWith('data:') ? captchaImg : `data:image/png;base64,${captchaImg}`"
            alt="验证码"
            @click="loadCaptcha"
          />
        </template>
      </van-field>

      <van-button
        v-if="tab === 'login'"
        type="primary"
        block
        round
        :loading="submitting"
        class="submit"
        @click="onSubmitLogin"
      >
        登录
      </van-button>
      <van-button
        v-else
        type="primary"
        block
        round
        :loading="submitting"
        class="submit"
        @click="onSubmitRegister"
      >
        注册并登录
      </van-button>
    </div>

    <p v-if="isWechatBrowser() && !wxAppId" class="hint muted">
      未配置微信网页授权（VITE_WECHAT_APP_ID），请使用账号登录
    </p>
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
  height: 32px;
  border-radius: 4px;
}

.hint {
  margin: 12px 0;
  font-size: 13px;
  color: #1989fa;
}

.muted {
  color: #969799;
  text-align: center;
}
</style>
