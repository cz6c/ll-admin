<script setup lang="ts">
/**
 * 文字 / 图片素材列表底栏
 */
import type { PosterLayerItem } from "@/composables/usePosterCanvas"

defineProps<{
  kind: "text" | "image"
  layers: PosterLayerItem[]
}>()

const emit = defineEmits<{
  done: []
  add: []
  pick: [id: string]
  remove: [id: string]
}>()
</script>

<template>
  <div class="material-panel">
    <div class="material-head">
      <strong>{{ kind === "text" ? "编辑文字" : "编辑图片" }}</strong>
      <button type="button" class="done" @click="emit('done')">完成</button>
    </div>
    <div class="material-row">
      <button type="button" class="material-card add" @click="emit('add')">
        <i :class="kind === 'text' ? 'i-carbon-text-font text-22px' : 'i-carbon-add text-22px'" />
        <span>{{ kind === "text" ? "添加文字" : "添加图片" }}</span>
      </button>
      <div v-for="item in layers" :key="item.id" class="material-card">
        <button type="button" class="card-main" @click="emit('pick', item.id)">
          <template v-if="kind === 'image'">
            <img v-if="item.preview" :src="item.preview" alt="" />
            <span v-else>{{ item.label }}</span>
          </template>
          <template v-else>
            {{ item.label }}
          </template>
        </button>
        <button
          type="button"
          class="card-del"
          aria-label="删除"
          @click.stop="emit('remove', item.id)"
        >
          ×
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
.material-panel {
  padding: 8px 12px 12px;
  background: #fff;
  color: #323233;

  .material-head {
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 10px;

    .done {
      border: 0;
      background: transparent;
      color: #1989fa;
      font-size: 14px;
      font-weight: 600;
    }
  }

  .material-row {
    display: flex;
    gap: 10px;
    overflow-x: auto;
    padding-bottom: 4px;
  }

  .material-card {
    position: relative;
    flex: 0 0 auto;
    width: 72px;
    height: 72px;
    border: 1px solid #ebedf0;
    border-radius: 8px;
    background: #f7f8fa;
    color: #323233;

    &.add {
      display: flex;
      flex-direction: column;
      gap: 4px;
      align-items: center;
      justify-content: center;
      font-size: 11px;
    }

    .card-main {
      width: 100%;
      height: 100%;
      padding: 6px;
      overflow: hidden;
      border: 0;
      border-radius: 8px;
      background: transparent;
      color: #323233;
      font-size: 12px;
      line-height: 1.3;
      text-align: left;

      img {
        width: 100%;
        height: 100%;
        object-fit: contain;
      }
    }

    .card-del {
      position: absolute;
      right: 2px;
      bottom: 2px;
      width: 18px;
      height: 18px;
      border: 0;
      border-radius: 50%;
      background: rgb(0 0 0 / 45%);
      color: #fff;
      font-size: 12px;
      line-height: 18px;
    }
  }
}
</style>
