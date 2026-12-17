/**
 * 套索选区视觉：黑灰蚂蚁线 + 蓝底网点填充
 * 适用：drawing / closing / inferring 叠加层绘制
 */
import { tracePath, type LassoPoint } from "./lassoMask";

const DASH = [6, 4] as const;

/**
 * 黑白交替蚂蚁线（对齐图1）
 * @param dashOffset rAF 累加偏移，形成 crawl
 */
export function drawMarchingAnts(
  ctx: CanvasRenderingContext2D,
  points: LassoPoint[],
  closed: boolean,
  dashOffset: number
): void {
  if (points.length < 2) return;
  ctx.save();
  ctx.lineWidth = 1.5;
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.setLineDash([...DASH]);

  tracePath(ctx, points, closed);
  ctx.lineDashOffset = -dashOffset;
  ctx.strokeStyle = "#f5f5f5";
  ctx.stroke();

  tracePath(ctx, points, closed);
  ctx.lineDashOffset = -dashOffset + DASH[0];
  ctx.strokeStyle = "#1f1f1f";
  ctx.stroke();
  ctx.restore();
}

/**
 * 闭合选区内半透明蓝底 + 细白网点（对齐图2）；pulse 0.65～1 用于 inferring 呼吸
 */
export function drawSelectionFill(
  ctx: CanvasRenderingContext2D,
  points: LassoPoint[],
  pulse = 1
): void {
  if (points.length < 3) return;
  const p = Math.min(1, Math.max(0.5, pulse));
  ctx.save();
  tracePath(ctx, points, true);
  ctx.fillStyle = `rgba(30, 64, 175, ${0.38 * p})`;
  ctx.fill();
  ctx.clip();

  const step = 6;
  const r = 0.9;
  ctx.fillStyle = `rgba(255, 255, 255, ${0.55 * p})`;
  const bounds = pathBounds(points);
  const x0 = Math.floor(bounds.minX / step) * step;
  const y0 = Math.floor(bounds.minY / step) * step;
  for (let y = y0; y <= bounds.maxY + step; y += step) {
    for (let x = x0; x <= bounds.maxX + step; x += step) {
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.restore();
}

function pathBounds(points: LassoPoint[]) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const pt of points) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  return { minX, minY, maxX, maxY };
}
