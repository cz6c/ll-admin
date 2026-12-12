<script setup lang="ts">
/**
 * 海报设计主页
 * 职责：我的设计列表 CRUD 入口；新建进入编辑器
 */
import { onMounted, ref } from "vue"
import { useRouter } from "vue-router"
import { showConfirmDialog, showLoadingToast, showToast, closeToast } from "vant"
import { deletePosterDesign, listPosterDesigns, type PosterDesignListItem } from "@/api/posterDesign"
import { useAuthStore } from "@/stores/auth"

defineOptions({ name: "PosterHome" })

const router = useRouter()
const auth = useAuthStore()

const loading = ref(false)
const refreshing = ref(false)
const list = ref<PosterDesignListItem[]>([])

function toast(message: string) {
  showToast({ message, duration: 2200 })
}

function formatTime(raw: string | Date | undefined) {
  if (!raw) return ""
  const d = typeof raw === "string" ? new Date(raw) : raw
  if (Number.isNaN(d.getTime())) return String(raw)
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

async function loadList() {
  loading.value = true
  try {
    list.value = await listPosterDesigns()
  } catch (e) {
    toast(e instanceof Error ? e.message : "加载失败")
  } finally {
    loading.value = false
    refreshing.value = false
  }
}

async function onRefresh() {
  refreshing.value = true
  await loadList()
}

function openNew() {
  router.push({ name: "editor" })
}

function openDesign(item: PosterDesignListItem) {
  router.push({ name: "editor", query: { id: String(item.designId) } })
}

async function onDelete(item: PosterDesignListItem, e: Event) {
  e.stopPropagation()
  try {
    await showConfirmDialog({ title: "删除设计", message: `确定删除「${item.title}」？` })
  } catch {
    return
  }
  showLoadingToast({ message: "删除中…", forbidClick: true, duration: 0 })
  try {
    await deletePosterDesign(item.designId)
    closeToast()
    toast("已删除")
    await loadList()
  } catch (err) {
    closeToast()
    toast(err instanceof Error ? err.message : "删除失败")
  }
}

function onLogout() {
  auth.logout()
  router.replace({ name: "login" })
}

onMounted(() => {
  loadList()
})
</script>

<template>
  <div class="home-page">
    <header class="home-header">
      <h1>我的设计</h1>
      <button type="button" class="ghost" @click="onLogout">退出</button>
    </header>

    <div class="toolbar">
      <van-button type="primary" round block @click="openNew">
        <i class="i-carbon-add text-16px mr-4px" />
        新建设计
      </van-button>
    </div>

    <van-pull-refresh v-model="refreshing" @refresh="onRefresh">
      <div v-if="!loading && list.length === 0" class="empty">暂无设计，点击上方新建</div>
      <ul class="grid">
        <li v-for="item in list" :key="item.designId" class="card" @click="openDesign(item)">
          <div class="cover">
            <img v-if="item.coverData" :src="item.coverData" alt="" />
            <div v-else class="cover-placeholder">无预览</div>
          </div>
          <div class="meta">
            <div class="title">{{ item.title }}</div>
            <div class="time">{{ formatTime(item.updateTime) }}</div>
          </div>
          <button type="button" class="del" aria-label="删除" @click="onDelete(item, $event)">
            <i class="i-carbon-trash-can text-16px" />
          </button>
        </li>
      </ul>
    </van-pull-refresh>
  </div>
</template>

<style scoped lang="scss">
.home-page {
  min-height: 100dvh;
  padding-bottom: 24px;
  background: #f7f8fa;
}

.home-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 16px 16px 8px;

  h1 {
    margin: 0;
    font-size: 20px;
    font-weight: 600;
  }

  .ghost {
    border: 0;
    background: transparent;
    color: #969799;
    font-size: 14px;
  }
}

.toolbar {
  padding: 8px 16px 12px;
}

.empty {
  padding: 48px 16px;
  color: #969799;
  font-size: 14px;
  text-align: center;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin: 0;
  padding: 0 16px 16px;
  list-style: none;
}

.card {
  position: relative;
  overflow: hidden;
  border-radius: 10px;
  background: #fff;
  box-shadow: 0 1px 4px rgb(0 0 0 / 6%);
}

.cover {
  aspect-ratio: 3 / 4;
  background: #f2f3f5;

  img {
    width: 100%;
    height: 100%;
    object-fit: cover;
  }
}

.cover-placeholder {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
  color: #c8c9cc;
  font-size: 13px;
}

.meta {
  padding: 8px 10px 12px;
}

.title {
  overflow: hidden;
  font-size: 14px;
  font-weight: 500;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.time {
  margin-top: 4px;
  color: #969799;
  font-size: 11px;
}

.del {
  position: absolute;
  top: 6px;
  right: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 28px;
  height: 28px;
  border: 0;
  border-radius: 50%;
  background: rgb(0 0 0 / 45%);
  color: #fff;
}
</style>
