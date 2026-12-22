<script setup lang="ts">
/**
 * 批量生成激活码弹窗
 * 填写数量与备注 → 生成 → 展示本次生成的码，可一键复制
 */
import { generateLicense } from "@/api/system/license";
import type { FormInstance, Rule } from "ant-design-vue/es/form";
import $feedback from "@/utils/feedback";

defineOptions({
  name: "GenerateLicenseForm"
});

const $emit = defineEmits(["success", "cancel"]);

const formRef = ref<FormInstance>();
const submitting = ref(false);
const generatedCodes = ref<string[]>([]);

const form = reactive({
  count: 10,
  remark: ""
});

const rules: Record<string, Rule[]> = {
  count: [{ required: true, message: "请输入生成数量", trigger: "blur" }]
};

async function submitForm() {
  try {
    await unref(formRef)?.validate();
  } catch {
    return;
  }
  submitting.value = true;
  try {
    const { data } = await generateLicense({
      count: form.count,
      remark: form.remark?.trim() || undefined
    });
    generatedCodes.value = data?.codes || [];
    $feedback.message.success(`已生成 ${generatedCodes.value.length} 个激活码`);
    $emit("success");
  } finally {
    submitting.value = false;
  }
}

async function copyCodes() {
  const text = generatedCodes.value.join("\n");
  try {
    await navigator.clipboard.writeText(text);
    $feedback.message.success("已复制到剪贴板");
  } catch {
    $feedback.message.error("复制失败，请手动选择复制");
  }
}
</script>

<template>
  <div>
    <template v-if="!generatedCodes.length">
      <a-form ref="formRef" :model="form" :rules="rules" :label-col="{ style: { width: '80px' } }">
        <a-form-item label="生成数量" name="count">
          <a-input-number v-model:value="form.count" :min="1" :max="500" :precision="0" style="width: 100%" />
        </a-form-item>
        <a-form-item label="备注" name="remark">
          <a-input v-model:value="form.remark" placeholder="可选，如闲鱼买家 ID" :maxlength="200" allow-clear />
        </a-form-item>
      </a-form>
      <div class="flex items-center justify-center">
        <a-space>
          <a-button type="primary" :loading="submitting" @click="submitForm">生 成</a-button>
          <a-button @click="$emit('cancel')">取 消</a-button>
        </a-space>
      </div>
    </template>

    <template v-else>
      <a-alert type="success" show-icon :message="`本次生成 ${generatedCodes.length} 个激活码`" class="mb-12px" />
      <a-textarea :value="generatedCodes.join('\n')" :rows="Math.min(12, Math.max(4, generatedCodes.length))" readonly />
      <div class="mt-12px flex items-center justify-center">
        <a-space>
          <a-button type="primary" @click="copyCodes">复制全部</a-button>
          <a-button @click="$emit('cancel')">关 闭</a-button>
        </a-space>
      </div>
    </template>
  </div>
</template>