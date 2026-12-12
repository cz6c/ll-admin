/**
 * 登录 / 注册 / 微信登录 API
 * 职责：复用 server main 鉴权入口，写入 posterH5 token
 */
import http from "@/utils/http"

interface ApiOk<T> {
  code: number
  msg?: string
  data: T
}

export interface TokenPayload {
  token: string
  openid?: string
}

export interface CaptchaImage {
  captchaEnabled: boolean
  img: string
  uuid: string
}

/** 账号密码登录 */
export async function loginByPassword(body: {
  userName: string
  password: string
  code?: string
  uuid?: string
}): Promise<TokenPayload> {
  const { data } = await http.post<ApiOk<TokenPayload>>("/login", body)
  if (!data?.data?.token) {
    throw new Error(data?.msg || "登录失败")
  }
  return data.data
}

/** 注册 */
export async function registerAccount(body: { userName: string; password: string }): Promise<void> {
  await http.post<ApiOk<unknown>>("/register", body)
}

/** 微信登录（小程序 mp / H5 oauth） */
export async function wxLogin(body: {
  code: string
  clientType?: "mp" | "h5"
  source?: string
}): Promise<TokenPayload> {
  const { data } = await http.post<ApiOk<TokenPayload>>("/wxLogin", body)
  if (!data?.data?.token) {
    throw new Error(data?.msg || "微信登录失败")
  }
  return data.data
}

/** 验证码图片；captchaEnabled=false 时可跳过 */
export async function fetchCaptchaImage(): Promise<CaptchaImage> {
  const { data } = await http.get<ApiOk<CaptchaImage>>("/captchaImage")
  return (
    data?.data || {
      captchaEnabled: false,
      img: "",
      uuid: ""
    }
  )
}
