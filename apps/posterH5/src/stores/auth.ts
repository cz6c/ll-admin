/**
 * 海报 H5 登录态
 * 职责：token 读写、登录/注册/微信登录、退出
 * 适用：路由守卫与页面调用
 */
import { defineStore } from "pinia"
import { ref } from "vue"
import { loginByPassword, registerAccount, wxLogin as wxLoginApi } from "@/api/auth"
import { clearAuthToken, readAuthToken, writeAuthToken } from "@/utils/authToken"

export const useAuthStore = defineStore("auth", () => {
  const token = ref<string>(readAuthToken())

  function setToken(next: string) {
    token.value = next
    writeAuthToken(next)
  }

  function clearToken() {
    setToken("")
  }

  function isLoggedIn() {
    // 以 localStorage 为准，避免 HTTP 401 清 token 后 pinia 残留
    const stored = readAuthToken()
    if (token.value !== stored) {
      token.value = stored
    }
    return Boolean(stored)
  }

  async function login(userName: string, password: string, captcha?: { code: string; uuid: string }) {
    const data = await loginByPassword({
      userName,
      password,
      code: captcha?.code,
      uuid: captcha?.uuid
    })
    setToken(data.token)
  }

  async function register(userName: string, password: string) {
    await registerAccount({ userName, password })
  }

  /** 微信登录：H5 用 oauth code + clientType=h5 */
  async function loginByWechat(code: string, clientType: "mp" | "h5" = "h5") {
    const data = await wxLoginApi({ code, clientType })
    setToken(data.token)
  }

  function logout() {
    clearToken()
    clearAuthToken()
  }

  return {
    token,
    setToken,
    clearToken,
    isLoggedIn,
    login,
    register,
    loginByWechat,
    logout
  }
})
