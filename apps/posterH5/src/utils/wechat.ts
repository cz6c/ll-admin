/**
 * 微信 H5 环境与网页授权辅助
 * 职责：判断微信内置浏览器、拼 oauth 跳转、从 URL 取 code
 */

/** 是否在微信内置浏览器 */
export function isWechatBrowser(): boolean {
  return /MicroMessenger/i.test(navigator.userAgent || "")
}

/**
 * 从当前 URL 取 oauth code（微信回调写在 search，hash 路由之前）
 */
export function takeOauthCodeFromUrl(): string | null {
  const search = new URLSearchParams(window.location.search || "")
  const code = search.get("code")
  if (!code) return null
  // 清掉 code/state，避免刷新重复换票
  search.delete("code")
  search.delete("state")
  const qs = search.toString()
  const next = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash || ""}`
  window.history.replaceState(null, "", next)
  return code
}

/**
 * 跳转公众号 snsapi_base 静默授权
 * @param appId 具备网页授权能力的公众号 appId
 */
export function redirectWechatOauth(appId: string) {
  const redirectUri = encodeURIComponent(`${window.location.origin}${window.location.pathname}`)
  const url =
    `https://open.weixin.qq.com/connect/oauth2/authorize` +
    `?appid=${encodeURIComponent(appId)}` +
    `&redirect_uri=${redirectUri}` +
    `&response_type=code&scope=snsapi_base&state=posterH5#wechat_redirect`
  window.location.href = url
}
