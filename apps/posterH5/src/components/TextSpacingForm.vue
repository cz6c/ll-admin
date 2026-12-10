<script setup lang="ts">
/**
 * 文字间距表单
 * why 行间距用百分比：对齐创客贴截图量级（如 200），写入 fabric 时 /100
 */
const charSpacing = defineModel<number>("charSpacing", { required: true })
const lineHeightPct = defineModel<number>("lineHeightPct", { required: true })
</script>

<template>
  <div class="spacing-form">
    <div class="row">
      <span class="label">字间距</span>
      <van-slider v-model="charSpacing" :min="-100" :max="200" class="slider" />
      <input v-model.number="charSpacing" class="value" type="number" />
    </div>
    <div class="row">
      <span class="label">行间距</span>
      <van-slider v-model="lineHeightPct" :min="80" :max="300" class="slider" />
      <input v-model.number="lineHeightPct" class="value" type="number" />
    </div>
  </div>
</template>

<style scoped lang="scss">
.spacing-form {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.row {
  display: flex;
  gap: 10px;
  align-items: center;
}

.label {
  flex: 0 0 52px;
  color: #323233;
  font-size: 13px;
}

.slider {
  flex: 1;
  min-width: 0;
}

.value {
  width: 56px;
  height: 28px;
  padding: 0 6px;
  border: 1px solid #dcdee0;
  border-radius: 6px;
  background: #f7f8fa;
  color: #323233;
  font-size: 13px;
  text-align: center;
}
</style>
