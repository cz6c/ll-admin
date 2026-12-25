<!--
  云相册备份助手独立壳（主窗内）
  职责：承载 iCloud 主页与本地相册；keep-alive 保留两页现场（勾选/筛选、宫格滚动与浏览模式）
  主题跟随 App 全局强制暗黑
-->
<script setup lang="ts">
defineOptions({ name: "AlbumLayout" });
</script>

<template>
  <div class="album-shell">
    <main class="shell-main">
      <router-view v-slot="{ Component }">
        <keep-alive include="AlbumIcloudSync,AlbumGallery">
          <component :is="Component" />
        </keep-alive>
      </router-view>
    </main>
  </div>
</template>

<style scoped lang="scss">
.album-shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--fill-color);
  color: var(--color-text);
}
.shell-main {
  flex: 1;
  overflow: hidden;
  min-height: 0;
}
</style>
