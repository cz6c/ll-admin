/**
 * posterH5 token 本地读写
 * 抽离为纯函数，避免 http ↔ pinia ↔ api 循环依赖
 */
const TOKEN_KEY = "poster_h5_token"

export function readAuthToken(): string {
  return localStorage.getItem(TOKEN_KEY) || ""
}

export function writeAuthToken(token: string) {
  if (token) {
    localStorage.setItem(TOKEN_KEY, token)
  } else {
    localStorage.removeItem(TOKEN_KEY)
  }
}

export function clearAuthToken() {
  localStorage.removeItem(TOKEN_KEY)
}
