<script lang="ts" setup>
/**
 * 试驾体验打分编辑页（新建 / 编辑共用）
 * 六维均已选 0.5-5（半分步进）且车辆名称非空后才可提交
 * 配图可选，最多 9 张；编辑阶段只本地预览，提交时再统一上传
 */
import type { DriveScorePayload } from '@/api/driveScore'
import type { DriveScoreDimension, DriveScoreScoreKey } from '@/constants/driveScoreDimensions'
import { onLoad } from '@dcloudio/uni-app'
import { computed, reactive, ref } from 'vue'
import { createDriveScore, getDriveScoreDetail, updateDriveScore } from '@/api/driveScore'
import {
  DRIVE_SCORE_DIMENSIONS,
  getDriveScoreAnchorHint,
} from '@/constants/driveScoreDimensions'
import {
  DRIVE_SCORE_REMARK_MAX_LENGTH,
  DRIVE_SCORE_REMARK_TEMPLATE,
} from '@/constants/driveScoreRemarkTemplate'
import { COMMON_UPLOAD_URL } from '@/utils/uploadFile'

defineOptions({ name: 'DriveScoreEdit' })

definePage({
  style: {
    navigationBarTitleText: '新建打分',
  },
})

const MAX_IMAGES = 9
const MAX_IMAGE_SIZE = 10 * 1024 * 1024

/** remote=已落库 URL；local=本地临时路径，提交时再上传 */
interface DraftImage {
  kind: 'remote' | 'local'
  src: string
}

const recordId = ref<number | null>(null)
const submitting = ref(false)
const loading = ref(false)

const form = reactive({
  vehicleName: '',
  remark: '',
  scorePowerResponse: 0,
  scoreChassisControl: 0,
  scoreSteeringBraking: 0,
  scoreNvhPosture: 0,
  scoreHmiAdas: 0,
  scoreEnergyRange: 0,
})

const draftImages = ref<DraftImage[]>([])
const expandedCodes = ref<string[]>([])

const isEdit = computed(() => recordId.value != null)

const canSubmit = computed(() => {
  if (!form.vehicleName.trim())
    return false
  return DRIVE_SCORE_DIMENSIONS.every((item) => {
    const score = Number(form[item.scoreKey])
    if (!(score >= 0.5 && score <= 5))
      return false
    return Math.abs(score * 2 - Math.round(score * 2)) < 1e-8
  })
})

function scoreOf(key: DriveScoreScoreKey) {
  return form[key] || 0
}

function onRateChange(key: DriveScoreScoreKey, value: number | { value?: number }) {
  const score = typeof value === 'number' ? value : Number(value?.value || 0)
  form[key] = score
}

function toggleGuide(code: string) {
  if (expandedCodes.value.includes(code))
    expandedCodes.value = expandedCodes.value.filter(item => item !== code)
  else
    expandedCodes.value = [...expandedCodes.value, code]
}

function uploadOne(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    uni.uploadFile({
      url: COMMON_UPLOAD_URL,
      filePath,
      name: 'file',
      formData: { fileType: 'driveScore' },
      success: (res) => {
        try {
          const json = JSON.parse(res.data as string)
          if (json?.code !== 0 && json?.code !== 200) {
            reject(new Error(json?.msg || '上传失败'))
            return
          }
          const payload = json?.data ?? json
          const url = payload?.url
          if (!url || typeof url !== 'string') {
            reject(new Error(json?.msg || '上传返回缺少 url'))
            return
          }
          resolve(url)
        }
        catch (err) {
          reject(err instanceof Error ? err : new Error('上传响应解析失败'))
        }
      },
      fail: (err) => {
        reject(err)
      },
    })
  })
}

/** 提交前：远端 URL 保留，本地图统一上传；任一张失败则抛错，不继续保存 */
async function resolveImageUrls(): Promise<string[]> {
  const result: string[] = []
  for (const item of draftImages.value.slice(0, MAX_IMAGES)) {
    if (item.kind === 'remote') {
      result.push(item.src)
      continue
    }
    const url = await uploadOne(item.src)
    result.push(url)
  }
  return result
}

function buildPayload(images: string[]): DriveScorePayload {
  return {
    vehicleName: form.vehicleName.trim(),
    remark: form.remark?.trim(),
    images,
    scorePowerResponse: form.scorePowerResponse,
    scoreChassisControl: form.scoreChassisControl,
    scoreSteeringBraking: form.scoreSteeringBraking,
    scoreNvhPosture: form.scoreNvhPosture,
    scoreHmiAdas: form.scoreHmiAdas,
    scoreEnergyRange: form.scoreEnergyRange,
  }
}

function addImages() {
  const remain = MAX_IMAGES - draftImages.value.length
  if (remain <= 0 || submitting.value)
    return

  // #ifdef MP-WEIXIN
  uni.chooseMedia({
    count: remain,
    mediaType: ['image'],
    sourceType: ['album', 'camera'],
    success: (res) => {
      const files = (res.tempFiles || []).slice(0, remain)
      appendLocalFiles(files.map(f => ({ path: f.tempFilePath, size: f.size })))
    },
  })
  // #endif

  // #ifndef MP-WEIXIN
  uni.chooseImage({
    count: remain,
    sizeType: ['compressed', 'original'],
    sourceType: ['album', 'camera'],
    success: (res) => {
      const raw = res.tempFilePaths
      const paths = Array.isArray(raw) ? raw : (raw ? [raw] : [])
      const files = paths.map((path, i) => ({
        path,
        size: res.tempFiles?.[i]?.size || 0,
      })).slice(0, remain)
      appendLocalFiles(files)
    },
  })
  // #endif
}

function appendLocalFiles(files: { path: string, size: number }[]) {
  if (!files.length)
    return
  const oversized = files.find(f => f.size > MAX_IMAGE_SIZE)
  if (oversized) {
    uni.showToast({ title: '单张图片不能超过10MB', icon: 'none' })
    return
  }
  const next = [...draftImages.value]
  for (const file of files) {
    if (next.length >= MAX_IMAGES)
      break
    next.push({ kind: 'local', src: file.path })
  }
  draftImages.value = next
}

function removeImage(index: number) {
  const list = [...draftImages.value]
  list.splice(index, 1)
  draftImages.value = list
}

function previewImage(index: number) {
  const urls = draftImages.value.map(item => item.src)
  if (!urls.length)
    return
  uni.previewImage({
    current: urls[index],
    urls,
  })
}

async function loadDetail(id: number) {
  loading.value = true
  try {
    const detail = await getDriveScoreDetail(id)
    recordId.value = detail.driveScoreId
    form.vehicleName = detail.vehicleName
    form.remark = detail.remark || ''
    draftImages.value = Array.isArray(detail.images)
      ? detail.images.filter(Boolean).map(src => ({ kind: 'remote' as const, src }))
      : []
    for (const dim of DRIVE_SCORE_DIMENSIONS)
      form[dim.scoreKey] = detail[dim.scoreKey]
    uni.setNavigationBarTitle({ title: '编辑打分' })
  }
  catch {
    // 业务/网络错误已由 http 层 toast
  }
  finally {
    loading.value = false
  }
}

onLoad((options?: Record<string, string>) => {
  const id = Number(options?.id)
  if (Number.isInteger(id) && id > 0) {
    loadDetail(id)
    return
  }
  form.remark = DRIVE_SCORE_REMARK_TEMPLATE
})

async function onSubmit() {
  if (!canSubmit.value || submitting.value)
    return
  submitting.value = true
  try {
    const images = await resolveImageUrls()
    // 上传成功后再写业务数据，避免半成品
    if (recordId.value) {
      await updateDriveScore({ ...buildPayload(images), driveScoreId: recordId.value })
    }
    else {
      await createDriveScore(buildPayload(images))
    }
    uni.showToast({ title: '已保存', icon: 'success' })
    setTimeout(() => {
      uni.navigateBack()
    }, 400)
  }
  catch (err) {
    const msg = err instanceof Error && err.message
      ? err.message
      : '保存失败，请重试'
    // 上传失败等本地错误需自行提示；http 业务错误已 toast
    if (!(err && typeof err === 'object' && 'code' in (err as object))) {
      uni.showToast({ title: msg.slice(0, 40), icon: 'none' })
    }
  }
  finally {
    submitting.value = false
  }
}

function guideOpen(dim: DriveScoreDimension) {
  return expandedCodes.value.includes(dim.code)
}
</script>

<template>
  <view class="page-shell">
    <view class="card">
      <text class="card-title">车辆信息：</text>
      <wd-input
        v-model="form.vehicleName"
        label="车辆名称"
        placeholder="如：车型或具体配置"
        required
        :maxlength="64"
        clearable
      />
      <text class="field-label">备注：</text>
      <wd-textarea
        v-model="form.remark"
        placeholder="按模版删留各【】中一项，或自由填写"
        :maxlength="DRIVE_SCORE_REMARK_MAX_LENGTH"
        show-word-limit
        auto-height
      />
    </view>

    <view class="card">
      <text class="card-title">配图（可选，最多{{ MAX_IMAGES }}张）</text>
      <text class="img-hint">选图后仅本地预览，保存时再上传</text>
      <view class="img-grid">
        <view
          v-for="(item, idx) in draftImages"
          :key="`${item.kind}-${item.src}-${idx}`"
          class="img-item"
        >
          <image class="img-thumb" :src="item.src" mode="aspectFill" @click="previewImage(idx)" />
          <view class="img-del" @click.stop="removeImage(idx)">
            ×
          </view>
        </view>
        <view
          v-if="draftImages.length < MAX_IMAGES"
          class="img-add"
          @click="addImages"
        >
          <text class="img-add-plus">+</text>
          <text class="img-add-tip">添加图片</text>
        </view>
      </view>
    </view>

    <view class="card">
      <text class="card-title">驾驶体验六维：</text>
      <view v-for="dim in DRIVE_SCORE_DIMENSIONS" :key="dim.code" class="score-card">
        <text class="score-title">{{ dim.title }}</text>
        <wd-rate
          :model-value="scoreOf(dim.scoreKey)"
          :num="5"
          allow-half
          clearable
          size="22"
          @change="(val: any) => onRateChange(dim.scoreKey, val)"
        />
        <text v-if="scoreOf(dim.scoreKey)" class="score-hint">
          {{ getDriveScoreAnchorHint(dim, scoreOf(dim.scoreKey)) }}
        </text>
        <text class="guide-toggle" @click="toggleGuide(dim.code)">
          {{ guideOpen(dim) ? '收起评判标准' : '评判标准' }}
        </text>
        <view v-if="guideOpen(dim)" class="guide-body">
          <text class="guide-item">{{ dim.criteria }}</text>
          <text class="guide-label">各档参考</text>
          <text v-for="n in 5" :key="n" class="guide-item">
            {{ n }} 分：{{ dim.anchors[n as 1|2|3|4|5] }}
          </text>
        </view>
      </view>
    </view>

    <view class="footer-safe">
      <wd-button block type="primary" :disabled="!canSubmit" :loading="submitting" @click="onSubmit">
        {{ isEdit ? '保存修改' : '提交打分' }}
      </wd-button>
    </view>
  </view>
</template>

<style scoped lang="scss">
.page-shell {
  min-height: 100vh;
  background: #f5f5f5;
  padding: 24rpx 24rpx calc(160rpx + env(safe-area-inset-bottom));
}

.card {
  background: #fff;
  border-radius: 16rpx;
  padding: 24rpx;
  margin-bottom: 24rpx;
}

.card-title {
  display: block;
  font-size: 28rpx;
  font-weight: 600;
  color: #1d2129;
  margin-bottom: 16rpx;
}

.field-label {
  display: block;
  margin: 16rpx 0 8rpx;
  font-size: 28rpx;
  color: #1d2129;
}

.img-hint {
  display: block;
  margin: -8rpx 0 16rpx;
  font-size: 22rpx;
  color: #86909c;
}

.img-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 16rpx;
}

.img-item,
.img-add {
  position: relative;
  width: 200rpx;
  height: 200rpx;
  border-radius: 12rpx;
  overflow: hidden;
}

.img-thumb {
  width: 100%;
  height: 100%;
  background: #f2f3f5;
}

.img-del {
  position: absolute;
  top: 0;
  right: 0;
  width: 44rpx;
  height: 44rpx;
  line-height: 40rpx;
  text-align: center;
  color: #fff;
  font-size: 28rpx;
  background: rgba(0, 0, 0, 0.55);
  border-bottom-left-radius: 12rpx;
}

.img-add {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  border: 2rpx dashed #c9cdd4;
  background: #fafafa;
  box-sizing: border-box;
}

.img-add-plus {
  font-size: 48rpx;
  color: #86909c;
  line-height: 1;
}

.img-add-tip {
  margin-top: 8rpx;
  font-size: 22rpx;
  color: #86909c;
}

.score-card + .score-card {
  margin-top: 28rpx;
  padding-top: 28rpx;
  border-top: 1rpx solid #f0f0f0;
}

.score-title {
  display: block;
  font-size: 30rpx;
  font-weight: 600;
  color: #1d2129;
  margin-bottom: 16rpx;
}

.score-hint {
  display: block;
  margin-top: 12rpx;
  font-size: 24rpx;
  color: #4e5969;
  line-height: 1.5;
}

.guide-toggle {
  display: block;
  margin-top: 12rpx;
  font-size: 24rpx;
  color: var(--wot-primary-6, #1688ff);
}

.guide-body {
  margin-top: 12rpx;
  padding: 16rpx;
  background: #f7f8fa;
  border-radius: 12rpx;
}

.guide-label {
  display: block;
  margin-top: 12rpx;
  font-size: 24rpx;
  font-weight: 600;
  color: #4e5969;
}

.guide-item {
  display: block;
  margin-top: 6rpx;
  font-size: 24rpx;
  color: #4e5969;
  line-height: 1.5;
}

.footer-safe {
  position: fixed;
  left: 0;
  right: 0;
  bottom: 0;
  padding: 16rpx 32rpx calc(16rpx + env(safe-area-inset-bottom));
  background: #fff;
  box-shadow: 0 -2rpx 12rpx rgba(0, 0, 0, 0.04);
}
</style>