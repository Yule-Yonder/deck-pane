// 桌面弹窗挂载容器：将卡片内部弹窗传送出右栏分页平滑容器，避免 fixed 被 transform/contain 截断在半屏内
import { createPortal } from "react-dom";
import type { ReactNode } from "react";

/** 桌面主画布内（分页容器外）的全局弹窗挂载节点 ID */
export const DESKTOP_MODAL_ROOT_ID = "desktop-modal-root";

/**
 * 将卡片内部弹窗传送到桌面主画布的弹窗根节点（`<main ref={canvasRef}>` 内、`#desktop-page-content` 外）。
 * 这样既能让 `fixed inset-0` 相对全屏视口居中与全屏展开，又保留命中区统计与事件监测；
 * 抽屉窗口或独立单测中不存在该节点时自动回退到 `document.body`。
 */
export function ModalPortal({ children }: { children: ReactNode }) {
  if (typeof document === "undefined") {
    return <>{children}</>;
  }
  const target =
    document.getElementById(DESKTOP_MODAL_ROOT_ID) ?? document.body;
  return createPortal(children, target);
}
