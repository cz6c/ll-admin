/**
 * 云相册备份助手前端配置
 * 职责：标题、后端根地址等与环境绑定的只读项
 * 适用：激活、埋点等需要读 `VITE_BASE_URL` 的页面
 */
export const productConfig = {
  // 标题
  title: import.meta.env.VITE_APP_TITLE,
  /** 后端根地址；与 Rust `api_base` 同源，来自各环境 `VITE_BASE_URL` */
  apiBase: String(import.meta.env.VITE_BASE_URL || "")
    .trim()
    .replace(/\/$/, "")
};
