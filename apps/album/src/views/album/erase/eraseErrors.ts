/**
 * 相册擦除错误 → 用户可读文案
 * @note 未识别的英文/异常原文不直接展示
 */
export function mapEraseErrorMessage(raw: unknown): string {
  const text = String(raw || "").trim();
  if (!text) return "擦除失败，请稍后重试";
  if (/migan_no_brush/i.test(text)) return "请先用画笔涂抹要擦除的区域";
  if (/migan_model_html_fallback|migan_model_too_small|migan_model_missing/i.test(text)) {
    return "擦除模型未就绪，请检查网络后重试";
  }
  if (/protobuf parsing failed|Can't create a session|ERROR_CODE:\s*7/i.test(text)) {
    return "擦除模型加载失败，请清除缓存后重试";
  }
  if (/migan_invalid_image|migan_canvas_unavailable|migan_empty_output/i.test(text)) {
    return "擦除失败，请换一张图或刷新后重试";
  }
  if (!/[\u4e00-\u9fff]/.test(text) || /keyerror|traceback|exception|onnx|protobuf/i.test(text)) {
    return "擦除失败，请稍后重试";
  }
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
}
