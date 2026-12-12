/**
 * 登录 / 注册 API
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

/**
 * 图形验证码（SVG 算式，与 admin 同源）
 * @note 必须带 uuid：服务端仅在有 uuid 时才生成并写入 Redis
 */
export async function fetchCaptchaImage(uuid: string): Promise<CaptchaImage> {
  const { data } = await http.get<ApiOk<CaptchaImage>>("/captchaImage", { params: { uuid } })
  return (
    data?.data || {
      captchaEnabled: false,
      img: "",
      uuid
    }
  )
}
