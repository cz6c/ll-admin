/**
 * Ant Design Vue 全局默认覆盖
 * 背景：antdv4 ConfigProvider 无 React 5.24+ 的 component config（如 modal.centered），
 * 只能改组件 props 默认值 / 包装静态方法。
 * 适用：main.ts 启动时调用一次
 */
import { Modal } from "ant-design-vue";
import type { ModalFuncProps } from "ant-design-vue";

type ModalStaticFn = (props: ModalFuncProps) => ReturnType<typeof Modal.confirm>;

/**
 * Modal 静态方法在类型上是 readonly，运行时对象仍可改写。
 * 这里收窄成可写映射，才能包一层默认 centered。
 */
type WritableModalStatic = {
  confirm: ModalStaticFn;
  info: ModalStaticFn;
  success: ModalStaticFn;
  error: ModalStaticFn;
  warning: ModalStaticFn;
};

/**
 * 为 Modal 静态方法补默认 centered（不影响调用方显式传入 false）
 */
function withCenteredDefault(fn: ModalStaticFn): ModalStaticFn {
  return props => fn({ centered: true, ...props });
}

/** 注册 antd 全局默认：Modal 垂直居中 */
export function setupAntdDefaults() {
  // <a-modal> 默认居中
  const centeredProp = (Modal as unknown as { props: { centered: { default: boolean } } }).props?.centered;
  if (centeredProp) {
    centeredProp.default = true;
  }

  // Modal.confirm / info / success / error / warning 默认居中
  const modalStatic = Modal as unknown as WritableModalStatic;
  modalStatic.confirm = withCenteredDefault(Modal.confirm);
  modalStatic.info = withCenteredDefault(Modal.info);
  modalStatic.success = withCenteredDefault(Modal.success);
  modalStatic.error = withCenteredDefault(Modal.error);
  modalStatic.warning = withCenteredDefault(Modal.warning);
}
