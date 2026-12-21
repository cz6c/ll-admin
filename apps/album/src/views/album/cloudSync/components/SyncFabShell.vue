<!--
  双云同步 FAB 共享壳
  职责：相册页左下角固定入口 + 右侧 Drawer
  适用：IcloudSyncFab / QzoneSyncFab；业务 Panel、删云、框选逻辑留在调用方
  @note fabStackIndex：0=贴底，1=在其上叠一颗；双云均固定左下，避免拖拽与点击冲突
  @note iCloud 抽屉灯箱由调用方挂原图预览；本壳只负责 FAB + Drawer
-->
<script setup lang="ts">
const props = withDefaults(
  defineProps<{
    drawerTitle: string;
    /** 追加到壳层 class `sync-fab-drawer` 之后 */
    drawerClass?: string;
    drawerWidth?: number;
    /** 左下纵向叠放序：0 最靠下（QQ），1 在其上（iCloud） */
    fabStackIndex?: number;
  }>(),
  {
    drawerClass: "",
    drawerWidth: 1024,
    fabStackIndex: 0
  }
);

defineOptions({ name: "AlbumSyncFabShell" });

const drawerOpen = defineModel<boolean>("drawerOpen", { default: false });

const FAB_SIZE_PX = 58;
const FAB_STACK_GAP_PX = 8;
const FAB_INSET_PX = 6;

const fabRootStyle = computed(() => ({
  left: `${FAB_INSET_PX}px`,
  bottom: `${FAB_INSET_PX + props.fabStackIndex * (FAB_SIZE_PX + FAB_STACK_GAP_PX)}px`
}));

function openDrawerFromFab() {
  drawerOpen.value = true;
}

const mergedDrawerClass = computed(() => {
  const extra = props.drawerClass?.trim();
  return extra ? `sync-fab-drawer ${extra}` : "sync-fab-drawer";
});
</script>

<template>
  <div class="fab-root" :style="fabRootStyle" @click="openDrawerFromFab">
    <slot name="fab" />
  </div>

  <a-drawer
    v-model:open="drawerOpen"
    :title="drawerTitle"
    placement="right"
    :width="drawerWidth"
    :class="mergedDrawerClass"
    :body-style="{ padding: '16px 20px', height: '100%', overflow: 'hidden' }"
  >
    <template #extra>
      <slot name="drawer-extra" />
    </template>
    <slot />
  </a-drawer>
</template>

<style scoped lang="scss">
.fab-root {
  position: fixed;
  z-index: 1000;
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 4px;
  pointer-events: auto;
  cursor: pointer;
  :deep(.fab-btn) {
    pointer-events: none;
  }
}
</style>

<style lang="scss">
/* 抽屉 body 撑满视口，业务区 flex 滚动 */
.sync-fab-drawer.ant-drawer .ant-drawer-body {
  display: flex;
  flex-direction: column;
}
</style>
