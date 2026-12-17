/**
 * 相册套索圈选：路径校验、自动闭合、生成擦除 mask
 * 适用：灯箱擦除态松手即擦；坐标为显示层 canvas 像素
 */

export interface LassoPoint {
  x: number;
  y: number;
}

/** 相邻点过近则丢弃，避免路径点爆炸 */
const MIN_POINT_DIST_PX = 2;
/**
 * 显示层填充面积下限（约 12×12）。
 * @note 原先 32×32 在放大后圈小物件时误杀；过小仍挡误触点击
 */
const MIN_AREA_PX = 12 * 12;

export type LassoFinalizeOk = {
  ok: true;
  points: LassoPoint[];
  area: number;
};

export type LassoFinalizeErr = {
  ok: false;
  /** tooFew：点数不足；tooSmall：面积过小 */
  reason: "tooFew" | "tooSmall";
};

/**
 * 追加路径点（过近跳过）
 */
export function appendLassoPoint(points: LassoPoint[], next: LassoPoint): void {
  const last = points[points.length - 1];
  if (!last) {
    points.push(next);
    return;
  }
  const dx = next.x - last.x;
  const dy = next.y - last.y;
  if (dx * dx + dy * dy < MIN_POINT_DIST_PX * MIN_POINT_DIST_PX) return;
  points.push(next);
}

/**
 * 松手容错：不足则失败；未闭合则直线连回起点；面积过小失败
 */
export function finalizeLassoPath(
  raw: LassoPoint[],
  canvasWidth: number,
  canvasHeight: number
): LassoFinalizeOk | LassoFinalizeErr {
  if (raw.length < 3) return { ok: false, reason: "tooFew" };

  const points = raw.map(p => ({ x: p.x, y: p.y }));
  const first = points[0];
  const last = points[points.length - 1];
  const closeThresh = Math.max(24, Math.min(canvasWidth, canvasHeight) * 0.03);
  const dx = last.x - first.x;
  const dy = last.y - first.y;
  if (Math.hypot(dx, dy) > closeThresh) {
    points.push({ x: first.x, y: first.y });
  } else if (dx !== 0 || dy !== 0) {
    // 已近乎闭合：显式落回起点，便于 fill/stroke close
    points.push({ x: first.x, y: first.y });
  }

  const area = polygonArea(points);
  if (area < MIN_AREA_PX) return { ok: false, reason: "tooSmall" };
  return { ok: true, points, area };
}

/**
 * 闭合路径 → 显示层 ImageData（alpha>0 为洞，供 MI-GAN host mask）
 */
export function buildLassoMaskImageData(
  width: number,
  height: number,
  closedPoints: LassoPoint[]
): ImageData {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return new ImageData(width, height);
  ctx.clearRect(0, 0, width, height);
  tracePath(ctx, closedPoints, true);
  ctx.fillStyle = "#ffffff";
  ctx.fill();
  return ctx.getImageData(0, 0, width, height);
}

/**
 * 在目标 ctx 上描闭合路径（不 stroke/fill）
 */
export function tracePath(
  ctx: CanvasRenderingContext2D,
  points: LassoPoint[],
  closed: boolean
): void {
  if (points.length === 0) return;
  ctx.beginPath();
  ctx.moveTo(points[0].x, points[0].y);
  for (let i = 1; i < points.length; i++) {
    ctx.lineTo(points[i].x, points[i].y);
  }
  if (closed) ctx.closePath();
}

/** 鞋带公式，返回绝对值面积 */
function polygonArea(points: LassoPoint[]): number {
  let sum = 0;
  const n = points.length;
  for (let i = 0; i < n; i++) {
    const a = points[i];
    const b = points[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}
