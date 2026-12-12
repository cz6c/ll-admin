<script setup lang="ts">
/**
 * 换图/添加素材选择
 * 适用：贴纸目录 + 本地上传；不含已有图层管理
 */
import { STICKER_CATALOG } from "@/assets/stickers/catalog"

const emit = defineEmits<{
  upload: []
  pick: [src: string]
}>()
</script>

<template>
  <div class="material-picker">
    <button type="button" class="card add" @click="emit('upload')">
      <i class="i-carbon-add text-22px" />
      <span>本地上传</span>
    </button>
    <button
      v-for="sticker in STICKER_CATALOG"
      :key="sticker.id"
      type="button"
      class="card"
      @click="emit('pick', sticker.src)"
    >
      <img :src="sticker.src" :alt="sticker.name" />
      <span>{{ sticker.name }}</span>
    </button>
  </div>
</template>

<style scoped lang="scss">
.material-picker {
  display: flex;
  gap: 10px;
  overflow-x: auto;
  padding-bottom: 4px;
}

.card {
  display: flex;
  flex: 0 0 auto;
  flex-direction: column;
  gap: 4px;
  align-items: center;
  justify-content: center;
  width: 72px;
  height: 72px;
  border: 1px solid #ebedf0;
  border-radius: 8px;
  background: #f7f8fa;
  color: #323233;
  font-size: 11px;

  img {
    width: 36px;
    height: 36px;
    object-fit: contain;
  }

  &.add {
    border-style: dashed;
    color: #1989fa;
  }
}
</style>
