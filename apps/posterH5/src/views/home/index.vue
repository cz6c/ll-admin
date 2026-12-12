<script setup lang="ts">
/**
 * 海报设计主页
 * 职责：我的设计列表 CRUD 入口；新建用 FloatingBubble 不占文档流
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
      <div class="home-header-main">
        <h1>我的设计</h1>
        <p class="sub">共 {{ list.length }} 个</p>
      </div>
      <button type="button" class="ghost" @click="onLogout">退出</button>
    </header>

    <van-pull-refresh v-model="refreshing" class="list-wrap" @refresh="onRefresh">
      <div v-if="!loading && list.length === 0" class="empty">
        <i class="i-carbon-image text-40px empty-icon" />
        <p>暂无设计</p>
        <p class="empty-hint">点击右下角 + 新建</p>
      </div>
      <ul v-else class="grid">
        <li v-for="item in list" :key="item.designId" class="card" @click="openDesign(item)">
          <div class="cover">
            <img v-if="item.coverData" :src="item.coverData" alt="" />
            <div v-else class="cover-placeholder">无预览</div>
          </div>
          <button type="button" class="del" aria-label="删除" @click="onDelete(item, $event)">
            <i class="i-carbon-trash-can text-16px" />
          </button>
        </li>
      </ul>
    </van-pull-refresh>

    <!-- 不占文档流；禁用 van-icon，槽内用 carbon -->
    <van-floating-bubble
      axis="xy"
      magnetic="x"
      :gap="{ x: 16, y: 24 }"
      aria-label="新建设计"
      @click="openNew"
    >
      <i class="i-carbon-add text-24px" />
    </van-floating-bubble>
  </div>
</template>

<style scoped lang="scss">
.home-page {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
  background: #f7f8fa;
}

.home-header {
  position: sticky;
  top: 0;
  z-index: 10;
  display: flex;
  flex-shrink: 0;
  align-items: flex-start;
  justify-content: space-between;
  padding: 12px;
  background: rgb(247 248 250 / 96%);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid #ebedf0;

  h1 {
    margin: 0;
    font-size: 22px;
    font-weight: 650;
    line-height: 1.2;
    color: #323233;
  }

  .sub {
    margin: 4px 0 0;
    color: #969799;
    font-size: 12px;
  }

  .ghost {
    margin-top: 4px;
    padding: 4px 0 4px 12px;
    border: 0;
    background: transparent;
    color: #969799;
    font-size: 14px;
  }
}

.list-wrap {
  flex: 1;
  min-height: 0;
}

.empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 52vh;
  padding: 32px 16px;
  color: #646566;
  font-size: 15px;
  text-align: center;

  .empty-icon {
    margin-bottom: 12px;
    color: #c8c9cc;
  }

  p {
    margin: 0;
  }

  .empty-hint {
    margin-top: 6px;
    color: #969799;
    font-size: 13px;
  }
}

.grid {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 12px;
  margin: 0;
  padding: 12px 16px 16px;
  list-style: none;
}

.card {
  position: relative;
  overflow: hidden;
  border-radius: 12px;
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

:deep(.van-floating-bubble) {
  width: 52px;
  height: 52px;
  background: var(--van-primary-color, #1989fa);
  box-shadow: 0 6px 16px rgb(25 137 250 / 35%);
}
</style>
