<script setup lang="tsx">
/**
 * 激活管理（云相册备份助手买断激活码）
 * 列表 / 筛选 / 分页；批量生成；解绑重置；吊销；修改备注
 */
import { listLicense, resetLicense, revokeLicense, updateLicenseTier } from "@/api/system/license";
import { LicenseItemVo, LicenseStatus, LicenseTier, ListLicenseDto } from "#/api/system/license";
import { formatToDatetime } from "@llcz/common";
import $feedback from "@/utils/feedback";
import { hasPermission } from "@/directives/modules/permission";
import { VxeGridProps } from "vxe-table";
import type { VxeGridBindOptions } from "#/vxe-grid";
import { useTable } from "@/hooks/useVxetable";
import { BtnOptionsProps } from "@/components/ToolButtons/ToolButton.vue";
import { SearchFormItem } from "@/components/FormView/type";
import GenerateLicenseForm from "./components/GenerateLicenseForm.vue";
import EditLicenseRemarkForm from "./components/EditLicenseRemarkForm.vue";

defineOptions({
  name: "License"
});

const route = useRoute();

const tierOptions: { label: string; value: LicenseTier }[] = [
  { label: "普通", value: "standard" },
  { label: "开发者", value: "developer" }
];

const statusOptions: { label: string; value: LicenseStatus; color: string }[] = [
  { label: "未激活", value: "unused", color: "default" },
  { label: "已激活", value: "activated", color: "success" },
  { label: "已吊销", value: "revoked", color: "error" }
];

function statusMeta(status: LicenseStatus) {
  return statusOptions.find(item => item.value === status);
}

const searchList = reactive<SearchFormItem[]>([
  {
    type: "input",
    prop: "code",
    label: "激活码"
  },
  {
    type: "select",
    prop: "licenseStatus",
    label: "状态",
    props: {
      options: statusOptions.map(({ label, value }) => ({ label, value }))
    }
  },
  {
    type: "input",
    prop: "remark",
    label: "备注"
  },
  {
    type: "select",
    prop: "tier",
    label: "档位",
    props: {
      options: tierOptions.map(({ label, value }) => ({ label, value }))
    }
  }
]);
const apiQuery = reactive<ListLicenseDto>({
  code: undefined,
  licenseStatus: undefined,
  tier: undefined,
  remark: undefined
});

const toolbarButtons: BtnOptionsProps[] = [
  {
    btnText: "生成激活码",
    props: {
      type: "primary"
    },
    icon: "ant-design:plus-outlined",
    authCode: "add",
    handleClick: () => {
      generateDialog.open = true;
    }
  }
];

const gridOptions = reactive<VxeGridProps<LicenseItemVo>>({
  height: "auto",
  loading: true,
  pagerConfig: {
    total: 0,
    currentPage: 1,
    pageSize: 10
  },
  toolbarConfig: {
    refreshOptions: {
      queryMethod: () => {
        return initListSearch();
      }
    },
    slots: {
      buttons: "toolbar_buttons"
    }
  },
  id: route.path, // 用户个性化记忆功能，必须确保 id 是整个全局唯一的
  customConfig: {
    storage: true,
    checkMethod({ column }) {
      return !["tools"].includes(column.field);
    }
  },
  columns: [
    { field: "licenseId", title: "编号", width: 80 },
    { field: "code", title: "激活码", width: 200 },
    { field: "tier", title: "档位", width: 100, slots: { default({ row }) { return <span>{row.tier === "developer" ? "开发者" : "普通"}</span>; } } },
    {
      field: "licenseStatus",
      title: "状态",
      width: 100,
      slots: {
        default({ row }) {
          const meta = statusMeta(row.licenseStatus);
          return <a-tag color={meta?.color}>{meta?.label || row.licenseStatus}</a-tag>;
        }
      }
    },
    { field: "machineId", title: "绑定机器码", minWidth: 220, showOverflow: "tooltip" },
    { field: "userId", title: "用户ID", width: 90 },
    {
      field: "activatedAt",
      title: "激活时间",
      width: 160,
      formatter: ({ row }) => {
        return row.activatedAt ? formatToDatetime(row.activatedAt) : "";
      }
    },
    {
      field: "createTime",
      title: "创建时间",
      width: 160,
      formatter: ({ row }) => {
        return formatToDatetime(row.createTime);
      }
    },
    { field: "remark", title: "备注", minWidth: 160, showOverflow: "tooltip" },
    {
      field: "tools",
      title: "操作",
      width: 260,
      fixed: "right",
      slots: {
        default: "tools_slot"
      }
    }
  ],
  data: []
});

const { gridRef, gridEvents, initListSearch, resetListSearch } = useTable({
  gridOptions,
  getListApi: listLicense,
  apiQuery
});

const rowButtons: BtnOptionsProps<LicenseItemVo>[] = [
  {
    btnText: "档位",
    props: {
      type: "primary"
    },
    icon: "ant-design:crown-outlined",
    authCode: "edit",
    handleClick: ({ row }) => {
      handleToggleTier(row);
    }
  },
  {
    btnText: "备注",
    props: {
      type: "primary"
    },
    icon: "ant-design:edit-outlined",
    authCode: "edit",
    handleClick: ({ row }) => {
      handleRemark(row);
    }
  },
  {
    btnText: "解绑重置",
    props: {
      type: "primary"
    },
    icon: "ant-design:unlock-outlined",
    authCode: "reset",
    visible: ({ row }) => hasPermission("reset") && row.licenseStatus === "activated",
    handleClick: ({ row }) => {
      handleReset(row);
    }
  },
  {
    btnText: "吊销",
    props: {
      type: "primary",
      danger: true
    },
    icon: "ant-design:stop-outlined",
    authCode: "revoke",
    visible: ({ row }) => hasPermission("revoke") && row.licenseStatus !== "revoked",
    handleClick: ({ row }) => {
      handleRevoke(row);
    }
  }
];

initListSearch();

/** 重置按钮操作 */
function handleResetSearch() {
  resetListSearch();
}

/** 解绑/重置：清空机器绑定，回到未激活，供换机 */
function handleReset(row: LicenseItemVo) {
  $feedback
    .confirm(`是否确认解绑重置激活码"${row.code}"？重置后原设备的下发码作废，该码可在新设备重新激活。`)
    .then(function () {
      return resetLicense(row.licenseId);
    })
    .then(() => {
      initListSearch();
      $feedback.message.success("已重置");
    })
    .catch(() => {});
}

/** 吊销：之后不可再激活 */
function handleRevoke(row: LicenseItemVo) {
  $feedback
    .confirm(`是否确认吊销激活码"${row.code}"？吊销后不可再激活，且不可重置。`)
    .then(function () {
      return revokeLicense(row.licenseId);
    })
    .then(() => {
      initListSearch();
      $feedback.message.success("已吊销");
    })
    .catch(() => {});
}

/** 生成激活码弹窗 */
const generateDialog = reactive({
  open: false
});

/** 修改备注弹窗 */
const remarkDialog = reactive<{ open: boolean; record: LicenseItemVo | null }>({
  open: false,
  record: null
});
async function handleToggleTier(row: LicenseItemVo) {
  const next = row.tier === "developer" ? "standard" : "developer";
  const label = next === "developer" ? "开发者" : "普通";
  try {
    await $feedback.confirm(`将激活码 "${row.code}" 设为${label}？`);
    await updateLicenseTier({ licenseId: row.licenseId, tier: next });
    initListSearch();
    $feedback.message.success("已更新档位");
  } catch {
    /* 取消 */
  }
}

function handleRemark(row: LicenseItemVo) {
  remarkDialog.record = row;
  remarkDialog.open = true;
}
</script>

<template>
  <div class="app-page cz-card">
    <!--表格数据-->
    <vxe-grid ref="gridRef" v-bind="gridOptions as VxeGridBindOptions" v-on="gridEvents">
      <template #form>
        <CcSearchForm v-model="apiQuery" :columns="searchList" @search="initListSearch" @reset="handleResetSearch" />
      </template>
      <template #toolbar_buttons>
        <CcToolButtons :buttons="toolbarButtons" size="middle" />
      </template>
      <template #tools_slot="data">
        <CcToolButtons :buttons="rowButtons" :data="data" :maxShowNum="3" />
      </template>
    </vxe-grid>

    <!-- 批量生成激活码 -->
    <CcDialog v-model:open="generateDialog.open" title="生成激活码" width="600px" :footer="null" destroy-on-close>
      <GenerateLicenseForm v-if="generateDialog.open" @success="initListSearch" @cancel="generateDialog.open = false" />
    </CcDialog>

    <!-- 修改备注 -->
    <CcDialog v-model:open="remarkDialog.open" title="修改备注" width="600px" :footer="null" destroy-on-close>
      <EditLicenseRemarkForm
        v-if="remarkDialog.open && remarkDialog.record"
        :record="remarkDialog.record"
        @success="initListSearch"
        @cancel="remarkDialog.open = false"
      />
    </CcDialog>
  </div>
</template>
