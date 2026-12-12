<script setup lang="ts">
/**
 * 文字样式弹层：加粗斜体等 + 字号 + 字/行间距
 * why 行间距用百分比：对齐创客贴量级（如 200），写入 fabric 时 /100
 */
import type { TextDirection } from "@/composables/usePosterCanvas";

const fontSize = defineModel<number>("fontSize", { required: true });
const charSpacing = defineModel<number>("charSpacing", { required: true });
const lineHeightPct = defineModel<number>("lineHeightPct", { required: true });

defineProps<{
  textDir: TextDirection;
}>();

const emit = defineEmits<{
  styleAction: [action: string];
  toggleDir: [];
  fontSizeChange: [v: number];
}>();

function onFontSize(v: number) {
  fontSize.value = v;
  emit("fontSizeChange", v);
}
</script>

<template>
  <div class="sheet-block">
    <div class="action-row">
      <button type="button" class="tool" @click="emit('styleAction', 'bold')"><b>B</b><span>加粗</span></button>
      <button type="button" class="tool" @click="emit('styleAction', 'italic')"><i>I</i><span>斜体</span></button>
      <button type="button" class="tool" @click="emit('styleAction', 'underline')"><span class="u">U</span><span>下划线</span></button>
      <button type="button" class="tool" @click="emit('styleAction', 'linethrough')"><span class="s">T</span><span>删除线</span></button>
      <button type="button" class="tool" @click="emit('toggleDir')">
        <span>{{ textDir === "horizontal" ? "一" : "丨" }}</span>
        <span>方向</span>
      </button>
    </div>
    <div class="slider-row">
      <span>文字大小</span>
      <van-slider :model-value="fontSize" :min="12" :max="96" @update:model-value="onFontSize" />
      <span>{{ fontSize }}</span>
    </div>
    <div class="slider-row">
      <span>字间距</span>
      <van-slider v-model="charSpacing" :min="-100" :max="200" />
      <span>{{ charSpacing }}</span>
    </div>
    <div class="slider-row">
      <span>行间距</span>
      <van-slider v-model="lineHeightPct" :min="80" :max="300" />
      <span>{{ lineHeightPct }}</span>
    </div>
  </div>
</template>

<style scoped lang="scss">
.sheet-block,
.action-row {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.action-row {
  flex-direction: row;
  overflow-x: auto;
}

.tool {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  min-width: 56px;
  padding: 6px;
  border: 0;
  background: transparent;
  color: #323233;
  font-size: 11px;

  .u {
    text-decoration: underline;
  }

  .s {
    text-decoration: line-through;
  }
}

.slider-row {
  display: flex;
  gap: 12px;
  align-items: center;
  padding: 0 6px;
  font-size: 12px;
  color: #646566;

  .van-slider {
    flex: 1;
  }
}
</style>
