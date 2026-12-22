<script setup lang="ts">
/**
 * 修改激活码备注弹窗（如闲鱼买家 ID）
 */
import { updateLicenseRemark } from "@/api/system/license";
import type { LicenseItemVo } from "#/api/system/license";
import $feedback from "@/utils/feedback";

defineOptions({
  name: "EditLicenseRemarkForm"
});

const props = defineProps<{
  record: LicenseItemVo;
}>();
const $emit = defineEmits(["success", "cancel"]);

const submitting = ref(false);
const form = reactive({
  remark: props.record?.remark || ""
});

async function submitForm() {
  submitting.value = true;
  try {
    await updateLicenseRemark({ licenseId: props.record.licenseId, remark: form.remark });
    $feedback.message.success("修改成功");
    $emit("success");
    $emit("cancel");
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div>
    <a-form :model="form" :label-col="{ style: { width: '80px' } }">
      <a-form-item label="激活码">
        <a-input :value="record.code" disabled />
      </a-form-item>
      <a-form-item label="备注" name="remark">
        <a-textarea v-model:value="form.remark" placeholder="如闲鱼买家 ID" :maxlength="200" :rows="3" show-count />
      </a-form-item>
    </a-form>
    <div class="flex items-center justify-center">
      <a-space>
        <a-button type="primary" :loading="submitting" @click="submitForm">确 定</a-button>
        <a-button @click="$emit('cancel')">取 消</a-button>
      </a-space>
    </div>
  </div>
</template>