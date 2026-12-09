/**
 * 一期本地贴纸目录（角标/促销条）
 * 适用：底栏「贴纸」面板；资源为内联 SVG data URL，免额外部署
 */

export interface StickerItem {
  id: string
  name: string
  /** 可直接给 fabric.Image.fromURL 的 src */
  src: string
}

function badgeSvg(label: string, bg: string, fg = "#fff"): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="160" height="64" viewBox="0 0 160 64">
  <rect x="4" y="8" width="152" height="48" rx="24" fill="${bg}"/>
  <text x="80" y="40" text-anchor="middle" font-size="28" font-family="Microsoft YaHei,sans-serif" font-weight="700" fill="${fg}">${label}</text>
</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

/** 预设贴纸列表 */
export const STICKER_CATALOG: StickerItem[] = [
  { id: "hot", name: "HOT", src: badgeSvg("HOT", "#E54D42") },
  { id: "new", name: "NEW", src: badgeSvg("NEW", "#1989FA") },
  { id: "sale", name: "特价", src: badgeSvg("特价", "#FF8F1F") },
  { id: "freeShip", name: "包邮", src: badgeSvg("包邮", "#07C160") },
  { id: "limited", name: "限时", src: badgeSvg("限时", "#7232DD") },
  { id: "burst", name: "爆款", src: badgeSvg("爆款", "#EE0A24") }
]
