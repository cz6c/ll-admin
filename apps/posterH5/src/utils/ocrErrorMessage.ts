/**
 * 将海报智能提取 / 本地擦除错误转成用户可读文案
 */
export function mapExtractErrorMessage(raw: unknown): string {
  const text = String(raw || "").trim()
  if (!text) return "提取失败，请稍后重试"

  if (/migan_model_missing/i.test(text)) {
    return "缺少擦除模型：请重新部署含 models 的构建，或配置 VITE_MIGAN_MODEL_URL"
  }
  if (/migan_model_html_fallback|migan_model_too_small/i.test(text)) {
    return "擦除模型未正确部署（下载到了网页而非 ONNX），请联系管理员重新发布"
  }
  if (/protobuf parsing failed|Can't create a session|ERROR_CODE:\s*7/i.test(text)) {
    return "擦除模型损坏或未部署，请清除站点缓存后重试；若仍失败请重新发布含模型的版本"
  }
  if (/migan_no_boxes/i.test(text)) {
    return "未识别到文字框，无法擦除"
  }
  if (/migan_no_brush/i.test(text)) {
    return "请先用画笔涂抹要擦除的区域"
  }
  if (/migan_invalid_image|migan_canvas_unavailable|migan_empty_output/i.test(text)) {
    return "本地擦除失败，请换一张图或刷新页面重试"
  }
  if (/vlm_not_configured|VLM 未配置/i.test(text)) {
    return "视觉模型未配置，请检查服务端 aliyun.vlm / zhipu.vlm"
  }
  if (/vlm_timeout|视觉模型超时/i.test(text)) {
    return "视觉模型超时，请稍后重试"
  }
  if (/AllocationQuota\.FreeTierOnly|FreeTierOnly|额度不足|额度已用尽|insufficient|quota/i.test(text)) {
    return "视觉模型额度不足或已用尽，请检查百炼/智谱密钥后重试"
  }
  if (/ocr_not_configured/i.test(text)) {
    return "视觉模型未配置，请检查服务端配置"
  }
  if (/no_text_detected|未识别到文字|未识别到可用文字|vlm_empty|vlm_parse_error/i.test(text)) {
    return "未识别到文字，请换一张文案更清晰的海报试试"
  }
  if (/qwen_ocr_|vlm_remote_|vlm_error/i.test(text)) {
    return `视觉模型调用失败：${text.replace(/^(qwen_ocr_|vlm_remote_|vlm_error:?)/, "")}`
  }
  return text
}
