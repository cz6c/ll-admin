<script setup lang="ts">
/**
 * 编辑器底栏总装：擦除 / 弹层 / 裁剪 / 主栏 / 列表 / 对象栏
 */
import { ref } from "vue"
import type { SheetMode } from "../editorTypes"
import { IMAGE_TOOLS, TEXT_TOOLS } from "../editorTypes"
import type { PosterLayerItem, TextDirection, TextListStyle } from "@/composables/usePosterCanvas"
import type { BgPickValue } from "./shared/BackgroundPicker.vue"
import EraseBar from "./bars/EraseBar.vue"
import MainToolBar from "./bars/MainToolBar.vue"
import MaterialListPanel from "./bars/MaterialListPanel.vue"
import ObjectEditBar from "./bars/ObjectEditBar.vue"
import CropBar from "./bars/CropBar.vue"
import BackgroundSheet from "./sheets/BackgroundSheet.vue"
import TextStyleSheet from "./sheets/TextStyleSheet.vue"
import EditorSheet from "./shared/EditorSheet.vue"
import InlineColorPicker from "./shared/InlineColorPicker.vue"
import TextSortActions from "./shared/TextSortActions.vue"
import LayerActions from "./shared/LayerActions.vue"
import NudgeActions from "./shared/NudgeActions.vue"
import FlipActions from "./shared/FlipActions.vue"
import MaterialPicker from "./shared/MaterialPicker.vue"

const brushSize = defineModel<number>("brushSize", { required: true })
const artboardBg = defineModel<BgPickValue | null>("artboardBg", { default: null })
const draftFontSize = defineModel<number>("draftFontSize", { required: true })
const draftCharSpacing = defineModel<number>("draftCharSpacing", { required: true })
const draftLineHeightPct = defineModel<number>("draftLineHeightPct", { required: true })
const draftColor = defineModel<string>("draftColor", { required: true })

defineProps<{
  eraseMode: boolean
  sheetMode: SheetMode | null
  cropping: boolean
  showMainBar: boolean
  showTextList: boolean
  showImageList: boolean
  showTextEdit: boolean
  showImageEdit: boolean
  hasBrushStroke: boolean
  textLayers: PosterLayerItem[]
  imageLayers: PosterLayerItem[]
  draftTextDir: TextDirection
  draftListStyle: TextListStyle | null
}>()

const emit = defineEmits<{
  clearBrush: []
  exitErase: []
  extract: []
  applyErase: []
  bgPick: [value: BgPickValue]
  bgUpload: []
  sheetClose: []
  sheetConfirm: []
  styleAction: [action: string]
  toggleDir: []
  fontSizeChange: [v: number]
  textColor: [hex: string]
  sortPick: [style: TextListStyle]
  layerAction: [action: "front" | "forward" | "backward" | "back"]
  nudge: [dx: number, dy: number]
  flip: [axis: "x" | "y"]
  materialUpload: []
  materialPick: [src: string]
  cropFinish: []
  mainTool: [key: string]
  listDone: []
  textAdd: []
  textPick: [id: string]
  textRemove: [id: string]
  imageAdd: []
  imagePick: [id: string]
  imageRemove: [id: string]
  copy: []
  textTool: [key: string]
  imageTool: [key: string]
}>()

const footerRef = ref<HTMLElement | null>(null)

/** 供父级测高 / ResizeObserver，避免 expose ref 解包不一致 */
function getFooterEl() {
  return footerRef.value
}

defineExpose({ getFooterEl })
</script>

<template>
  <footer ref="footerRef" class="editor-footer">
    <EraseBar
      v-if="eraseMode"
      v-model:brush-size="brushSize"
      :has-brush-stroke="hasBrushStroke"
      @clear="emit('clearBrush')"
      @cancel="emit('exitErase')"
      @extract="emit('extract')"
      @apply="emit('applyErase')"
    />

    <template v-else>
      <BackgroundSheet
        v-if="sheetMode === 'background'"
        v-model:artboard-bg="artboardBg"
        @pick="emit('bgPick', $event)"
        @upload="emit('bgUpload')"
        @close="emit('sheetClose')"
        @confirm="emit('sheetConfirm')"
      />

      <EditorSheet
        v-else-if="sheetMode"
        :show="true"
        @close="emit('sheetClose')"
        @confirm="emit('sheetConfirm')"
      >
        <TextStyleSheet
          v-if="sheetMode === 'style'"
          v-model:font-size="draftFontSize"
          v-model:char-spacing="draftCharSpacing"
          v-model:line-height-pct="draftLineHeightPct"
          :text-dir="draftTextDir"
          @style-action="emit('styleAction', $event)"
          @toggle-dir="emit('toggleDir')"
          @font-size-change="emit('fontSizeChange', $event)"
        />
        <InlineColorPicker
          v-else-if="sheetMode === 'color'"
          tone="light"
          :model-value="draftColor"
          @update:model-value="emit('textColor', $event)"
        />
        <TextSortActions
          v-else-if="sheetMode === 'sort'"
          :active="draftListStyle"
          @pick="emit('sortPick', $event)"
        />
        <LayerActions v-else-if="sheetMode === 'layer'" @action="emit('layerAction', $event)" />
        <NudgeActions
          v-else-if="sheetMode === 'nudge'"
          @nudge="(dx, dy) => emit('nudge', dx, dy)"
        />
        <FlipActions v-else-if="sheetMode === 'flip'" @flip="emit('flip', $event)" />
        <MaterialPicker
          v-else-if="sheetMode === 'material'"
          @upload="emit('materialUpload')"
          @pick="emit('materialPick', $event)"
        />
      </EditorSheet>

      <CropBar v-else-if="cropping" @finish="emit('cropFinish')" />

      <template v-else>
        <MainToolBar v-if="showMainBar" @tool="emit('mainTool', $event)" />
        <MaterialListPanel
          v-else-if="showTextList"
          kind="text"
          :layers="textLayers"
          @done="emit('listDone')"
          @add="emit('textAdd')"
          @pick="emit('textPick', $event)"
          @remove="emit('textRemove', $event)"
        />
        <MaterialListPanel
          v-else-if="showImageList"
          kind="image"
          :layers="imageLayers"
          @done="emit('listDone')"
          @add="emit('imageAdd')"
          @pick="emit('imagePick', $event)"
          @remove="emit('imageRemove', $event)"
        />
        <ObjectEditBar
          v-else-if="showTextEdit"
          :tools="TEXT_TOOLS"
          @copy="emit('copy')"
          @tool="emit('textTool', $event)"
        />
        <ObjectEditBar
          v-else-if="showImageEdit"
          :tools="IMAGE_TOOLS"
          @copy="emit('copy')"
          @tool="emit('imageTool', $event)"
        />
      </template>
    </template>
  </footer>
</template>

<style scoped lang="scss">
.editor-footer {
  position: absolute;
  right: 0;
  bottom: 0;
  left: 0;
  z-index: 10;
  background: #fff;
  border-top: 1px solid #ebedf0;
  padding-bottom: var(--poster-safe-bottom);
}
</style>
