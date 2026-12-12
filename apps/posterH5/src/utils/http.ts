/**
 * 海报 H5 HTTP 薄封装（对齐 admin：baseURL=/api，响应 { code, msg, data }）
 * 自动附带 Bearer token；401 清登录态并跳转登录
 */
import axios, { type AxiosResponse } from "axios"
import { showToast } from "vant"
import { clearAuthToken, readAuthToken } from "@/utils/authToken"
import { mapExtractErrorMessage } from "./ocrErrorMessage"

interface ApiBody<T = unknown> {
  code?: number
  msg?: string
  message?: string
  data?: T
}

const http = axios.create({
  baseURL: import.meta.env.VITE_BASE_URL || import.meta.env.VITE_API_BASE_URL || "/api",
  timeout: 120000
})

function toastMessage(raw: unknown) {
  const text = mapExtractErrorMessage(raw)
  showToast({
    type: "text",
    message: text,
    duration: 3200,
    forbidClick: false
  })
}

function redirectToLogin() {
  // hash 路由：保留当前路径作 redirect
  const hash = window.location.hash || "#/home"
  const path = hash.replace(/^#/, "") || "/home"
  if (path.startsWith("/login")) return
  window.location.hash = `#/login?redirect=${encodeURIComponent(path)}`
}

function handleUnauthorized() {
  clearAuthToken()
  redirectToLogin()
}

http.interceptors.request.use(config => {
  const token = readAuthToken()
  if (token) {
    config.headers = config.headers ?? {}
    ;(config.headers as Record<string, string>).Authorization = `Bearer ${token}`
  }
  return config
})

http.interceptors.response.use(
  (response: AxiosResponse<ApiBody>) => {
    const res = response.data
    if (res && typeof res === "object" && "code" in res) {
      if (res.code !== 200) {
        if (res.code === 401) {
          handleUnauthorized()
        }
        toastMessage(res.msg || res.message || "请求失败")
        return Promise.reject(new Error(res.msg || res.message || "请求失败"))
      }
    }
    return response
  },
  error => {
    const status = error?.response?.status
    const data = error?.response?.data as ApiBody | string | undefined
    if (status === 401) {
      handleUnauthorized()
    }
    let message = "网络异常，请稍后重试"
    if (status === 404) {
      message = "接口不存在(404)，请确认已启动后端且代理指向 6060"
    } else if (typeof data === "string" && data.trim()) {
      message = data.slice(0, 120)
    } else if (data && typeof data === "object") {
      message = data.msg || data.message || message
    } else if (error?.message) {
      message = error.message
    }
    toastMessage(message)
    return Promise.reject(error)
  }
)

export default http
