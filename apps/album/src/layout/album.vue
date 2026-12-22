<!--
  云相册备份助手独立壳（主窗内）
  职责：承载 iCloud 主页与本地相册；keep-alive 保留 iCloud 勾选/筛选/意图
  主题跟随 App 全局强制暗黑
-->
<script setup lang="ts">
defineOptions({ name: "AlbumLayout" });
</script>

<template>
  <div class="album-shell">
    <main class="shell-main">
      <router-view v-slot="{ Component }">
        <keep-alive include="AlbumIcloudSync">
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
