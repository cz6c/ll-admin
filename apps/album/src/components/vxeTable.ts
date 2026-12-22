/**
 * 相册 VXE 表格全局注册
 * 职责：暗黑主题、行高 48、纵向虚拟滚动、意图态 checkbox 列；供文件列表与 iCloud 抽屉列表使用
 * 适用：registerGlobComp；页面用 vxe-table + vxe-column，iCloud 列表用 vxe-grid 的 top 插槽，不引入管理端 Grid 分页栈
 */
import type { App } from "vue";
import { VxeTooltip } from "vxe-pc-ui";
import { VxeColumn, VxeGrid, VxeTable, VxeUI } from "vxe-table";

VxeUI.setConfig({
  table: {
    stripe: false,
    border: "inner",
    round: false,
    showOverflow: "tooltip",
    showHeaderOverflow: "tooltip",
    showHeader: true,
    align: "left",
    headerAlign: "left",
    emptyText: "暂无数据",
    cellConfig: {
      height: 48
    },
    headerCellConfig: {
      height: 40
    },
    rowConfig: {
      isHover: true,
      isCurrent: false
    },
    columnConfig: {
      minWidth: 64
    },
    virtualYConfig: {
      enabled: true,
      gt: 60
    }
  }
});

/**
 * 注册 vxe-table / 列 / tooltip，并切到暗黑主题属性
 * @param app Vue 应用实例
 */
export function registerVxeTable(app: App) {
  // 相册全局强制暗黑；须在挂载前写上，cssvar 色板才会走 dark
  document.documentElement.setAttribute("data-vxe-ui-theme", "dark");
  app.use(VxeTooltip);
  app.use(VxeTable);
  app.use(VxeColumn);
  // vxe-grid 仅用于 iCloud 列表的 top 插槽承载列表头部；表格方法由 grid 透传
  app.use(VxeGrid);
}
