/**
 * 海报选中框样式（对齐创客贴）
 * 蓝边框 + 白圆角点/胶囊边点；左上删除；下方旋转/移动；顶部操作提示
 */
import { fabric } from "fabric"

const BORDER = "#1989fa"
const HANDLE_FILL = "#ffffff"
const HANDLE_STROKE = "#1989fa"
const ICON = "#323233"

type SelectionKind = "text" | "image"

/** 选中框控件改动物体后写入历史（删除 / 双击复位旋转等） */
let onControlCommit: (() => void) | null = null

/** @deprecated 同 setPosterSelectionCommitHook */
export function setPosterSelectionDeleteHook(fn: (() => void) | null) {
  onControlCommit = fn
}

/** 注册选中框控件提交后的历史/选中回调 */
export function setPosterSelectionCommitHook(fn: (() => void) | null) {
  onControlCommit = fn
}

/** 旋转钮双击判定间隔 */
const ROTATE_DBLCLICK_MS = 350
let lastRotateTapAt = 0

function circlePath(ctx: CanvasRenderingContext2D, left: number, top: number, r: number) {
  ctx.beginPath()
  ctx.arc(left, top, r, 0, Math.PI * 2)
  ctx.fill()
  ctx.stroke()
}

/** 白色圆角控制点 */
function renderCorner(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  _style: unknown,
  _obj: fabric.Object
) {
  const r = 7
  ctx.save()
  ctx.fillStyle = HANDLE_FILL
  ctx.strokeStyle = HANDLE_STROKE
  ctx.lineWidth = 1.5
  circlePath(ctx, left, top, r)
  ctx.restore()
}

/** 边中胶囊手柄：左右横放，上下竖放 */
function renderPill(
  this: fabric.Control,
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  _style: unknown,
  fabricObject: fabric.Object
) {
  const horizontal = Math.abs(this.x || 0) > Math.abs(this.y || 0)
  const w = horizontal ? 14 : 8
  const h = horizontal ? 8 : 14
  ctx.save()
  ctx.translate(left, top)
  ctx.rotate(fabric.util.degreesToRadians(fabricObject.angle || 0))
  ctx.fillStyle = HANDLE_FILL
  ctx.strokeStyle = HANDLE_STROKE
  ctx.lineWidth = 1.5
  const r = 4
  const x = -w / 2
  const y = -h / 2
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
  ctx.fill()
  ctx.stroke()
  ctx.restore()
}

/** 左上角删除 */
function renderDelete(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  _style: unknown,
  _obj: fabric.Object
) {
  const r = 9
  ctx.save()
  ctx.fillStyle = HANDLE_FILL
  ctx.strokeStyle = HANDLE_STROKE
  ctx.lineWidth = 1.5
  circlePath(ctx, left, top, r)
  ctx.strokeStyle = ICON
  ctx.lineWidth = 1.6
  ctx.lineCap = "round"
  const s = 3.5
  ctx.beginPath()
  ctx.moveTo(left - s, top - s)
  ctx.lineTo(left + s, top + s)
  ctx.moveTo(left + s, top - s)
  ctx.lineTo(left - s, top + s)
  ctx.stroke()
  ctx.restore()
}

function renderRotateBtn(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  _style: unknown,
  _obj: fabric.Object
) {
  const r = 12
  ctx.save()
  ctx.fillStyle = HANDLE_FILL
  ctx.strokeStyle = HANDLE_STROKE
  ctx.lineWidth = 1.5
  circlePath(ctx, left, top, r)
  ctx.strokeStyle = ICON
  ctx.lineWidth = 1.6
  ctx.beginPath()
  ctx.arc(left, top, 5, -Math.PI * 0.2, Math.PI * 1.2)
  ctx.stroke()
  // 箭头头
  ctx.beginPath()
  ctx.moveTo(left + 4, top - 5)
  ctx.lineTo(left + 7, top - 1)
  ctx.lineTo(left + 2, top - 1)
  ctx.closePath()
  ctx.fillStyle = ICON
  ctx.fill()
  ctx.restore()
}

function renderMoveBtn(
  ctx: CanvasRenderingContext2D,
  left: number,
  top: number,
  _style: unknown,
  _obj: fabric.Object
) {
  const r = 12
  ctx.save()
  ctx.fillStyle = HANDLE_FILL
  ctx.strokeStyle = HANDLE_STROKE
  ctx.lineWidth = 1.5
  circlePath(ctx, left, top, r)
  ctx.strokeStyle = ICON
  ctx.fillStyle = ICON
  ctx.lineWidth = 1.5
  ctx.lineCap = "round"
  const a = 5
  // 十字箭头
  ctx.beginPath()
  ctx.moveTo(left, top - a)
  ctx.lineTo(left, top + a)
  ctx.moveTo(left - a, top)
  ctx.lineTo(left + a, top)
  ctx.stroke()
  const drawHead = (x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) => {
    ctx.beginPath()
    ctx.moveTo(x1, y1)
    ctx.lineTo(x2, y2)
    ctx.lineTo(x3, y3)
    ctx.closePath()
    ctx.fill()
  }
  drawHead(left, top - a - 1, left - 2.5, top - a + 3, left + 2.5, top - a + 3)
  drawHead(left, top + a + 1, left - 2.5, top + a - 3, left + 2.5, top + a - 3)
  drawHead(left - a - 1, top, left - a + 3, top - 2.5, left - a + 3, top + 2.5)
  drawHead(left + a + 1, top, left + a - 3, top - 2.5, left + a - 3, top + 2.5)
  ctx.restore()
}

function renderTip(tip: string) {
  return function (
    this: fabric.Control,
    ctx: CanvasRenderingContext2D,
    left: number,
    top: number
  ) {
    ctx.save()
    ctx.font = "12px Microsoft YaHei, sans-serif"
    ctx.textAlign = "center"
    ctx.textBaseline = "middle"
    ctx.lineWidth = 3
    ctx.strokeStyle = "rgba(0,0,0,0.45)"
    ctx.fillStyle = "#ffffff"
    ctx.strokeText(tip, left, top)
    ctx.fillText(tip, left, top)
    ctx.restore()
  }
}

function deleteHandler(_eventData: MouseEvent, transform: { target?: fabric.Object | null }) {
  const target = transform.target
  const canvas = target?.canvas
  if (!canvas || !target) return true
  canvas.remove(target)
  canvas.discardActiveObject()
  canvas.requestRenderAll()
  onControlCommit?.()
  return true
}

/**
 * 旋转钮 mouseUp：短间隔二次抬起视为双击，绕素材中心回正到 0°
 * why 用 rotate(0) 而非 set(angle)：fabric.rotate 会临时改 origin 到 center，避免 left/top 锚点导致位移
 */
function rotateMouseUpHandler(
  _eventData: MouseEvent,
  transform: { target?: fabric.Object | null }
) {
  const now = Date.now()
  if (now - lastRotateTapAt <= ROTATE_DBLCLICK_MS) {
    lastRotateTapAt = 0
    const target = transform.target
    if (!target) return true
    target.centeredRotation = true
    target.rotate(0)
    target.setCoords()
    target.canvas?.requestRenderAll()
    onControlCommit?.()
    return true
  }
  lastRotateTapAt = now
  return true
}

function styleBase(): Partial<fabric.IObjectOptions> {
  return {
    borderColor: BORDER,
    borderScaleFactor: 2,
    cornerColor: HANDLE_FILL,
    cornerStrokeColor: HANDLE_STROKE,
    cornerStyle: "circle",
    cornerSize: 14,
    transparentCorners: false,
    borderOpacityWhenMoving: 1,
    padding: 2,
    /** 旋转（含双击回正）绕几何中心，避免位移 */
    centeredRotation: true
  }
}

function buildControls(kind: SelectionKind): Record<string, fabric.Control> {
  // @types/fabric 未声明 controlsUtils，运行时 fabric@5 自带
  const utils = (fabric as unknown as { controlsUtils: Record<string, (...args: never[]) => unknown> })
    .controlsUtils
  const tip = kind === "text" ? "双击进行编辑" : "双指进行缩放"

  const corner = (x: number, y: number) =>
    new fabric.Control({
      x,
      y,
      cursorStyleHandler: utils.scaleCursorStyleHandler as fabric.Control["cursorStyleHandler"],
      actionHandler: utils.scalingEqually as fabric.Control["actionHandler"],
      render: renderCorner,
      sizeX: 16,
      sizeY: 16
    })

  const pill = (x: number, y: number, handler: unknown) =>
    new fabric.Control({
      x,
      y,
      cursorStyleHandler: utils.scaleSkewCursorStyleHandler as fabric.Control["cursorStyleHandler"],
      actionHandler: handler as fabric.Control["actionHandler"],
      render: renderPill,
      sizeX: x === 0 ? 10 : 18,
      sizeY: x === 0 ? 18 : 10
    })

  const controls: Record<string, fabric.Control> = {
    // 左上：删除（替换默认等比缩放）
    tl: new fabric.Control({
      x: -0.5,
      y: -0.5,
      cursorStyle: "pointer",
      mouseUpHandler: deleteHandler,
      render: renderDelete,
      sizeX: 20,
      sizeY: 20
    }),
    tr: corner(0.5, -0.5),
    bl: corner(-0.5, 0.5),
    br: corner(0.5, 0.5),
    // 下方旋转 / 移动
    mbr: new fabric.Control({
      x: -0.18,
      y: 0.5,
      offsetY: 28,
      cursorStyleHandler: utils.rotationStyleHandler as fabric.Control["cursorStyleHandler"],
      actionHandler: utils.rotationWithSnapping as fabric.Control["actionHandler"],
      mouseUpHandler: rotateMouseUpHandler,
      actionName: "rotate",
      render: renderRotateBtn,
      sizeX: 26,
      sizeY: 26
    }),
    mbm: new fabric.Control({
      x: 0.18,
      y: 0.5,
      offsetY: 28,
      cursorStyle: "move",
      actionHandler: utils.dragHandler as fabric.Control["actionHandler"],
      actionName: "drag",
      render: renderMoveBtn,
      sizeX: 26,
      sizeY: 26
    }),
    tip: new fabric.Control({
      x: 0,
      y: -0.5,
      offsetY: -22,
      cursorStyle: "default",
      mouseDownHandler: () => false,
      render: renderTip(tip),
      sizeX: 1,
      sizeY: 1
    })
  }

  // 仅图片保留四边胶囊；文字不要左右边点
  if (kind === "image") {
    controls.ml = pill(-0.5, 0, utils.scalingXOrSkewingY)
    controls.mr = pill(0.5, 0, utils.scalingXOrSkewingY)
    controls.mt = pill(0, -0.5, utils.scalingYOrSkewingX)
    controls.mb = pill(0, 0.5, utils.scalingYOrSkewingX)
  }

  return controls
}

/**
 * 给文字/贴纸套上创客贴式选中框
 */
export function applyPosterSelectionStyle(obj: fabric.Object, kind: SelectionKind) {
  obj.set(styleBase())
  obj.controls = buildControls(kind)
  // 隐藏默认顶部旋转点；文字再关掉左右中点（避免继承原型控件）
  if (kind === "text") {
    obj.setControlsVisibility({ mtr: false, ml: false, mr: false, mt: false, mb: false })
  } else {
    obj.setControlsVisibility({ mtr: false })
  }
}

/**
 * 按 posterRole 恢复选中样式（历史回放 / 复制后）
 */
export function restorePosterSelectionStyle(obj: fabric.Object) {
  const role = (obj as fabric.Object & { posterRole?: string }).posterRole
  if (role === "text") applyPosterSelectionStyle(obj, "text")
  else if (role === "sticker") applyPosterSelectionStyle(obj, "image")
}
