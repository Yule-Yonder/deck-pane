// 卡片内嵌预览上下文：卡栈缩略层 / hover 完整卡浮层复用宿主真实卡片组件时，
// 让 CardShell 采用内嵌模式（不 fixed 定位、不挂拖拽/缩放）；interactive 表示 hover 放大预览，
// 此时恢复头部操作区（卡片设置/未读徽标等 extraHeaderActions 与卡片菜单），缩略层维持只读隐藏。
import { createContext, useContext, type ReactNode } from "react";

export interface CardPreviewContextValue {
  /** 是否处于内嵌预览（卡栈缩略 / hover 完整卡） */
  embedded: boolean;
  /** 是否为可交互的 hover 放大预览；缩略层为 false/缺省 */
  interactive?: boolean;
}

const DEFAULT_PREVIEW: CardPreviewContextValue = { embedded: false, interactive: false };

const CardPreviewContext = createContext<CardPreviewContextValue>(DEFAULT_PREVIEW);

export const CardPreviewProvider = CardPreviewContext.Provider;

/** 沙箱工作区槽位注入的头部扩展按钮上下文（如「放大 / 还原」），直接并入 CardShell 标题栏单行操作区。 */
export const SlotHeaderActionContext = createContext<ReactNode>(null);

/** 沙箱工作区槽位注入的序号徽标上下文（如 "05"），用于在标题前渲染与工作区对齐的序号标签。 */
export const SlotHeaderOrdinalContext = createContext<string | undefined>(undefined);

export interface CardPreviewState extends CardPreviewContextValue {
  /** 是否为不可交互的只读缩略层（embedded=true && !interactive）：唯一用于跳过查询/隐藏操作栏的门禁 */
  isReadOnlyPreview: boolean;
  /** 是否允许交互（菜单、按钮、弹窗、总线查询统一读它，避免按主题逐个漏判） */
  canInteract: boolean;
  /** 是否允许自由定位/拖拽/缩放（仅 !embedded 的自由桌面画布） */
  canFreePosition: boolean;
}

/** 读取当前卡片的预览/交互语义状态（优先使用 isReadOnlyPreview / canInteract / canFreePosition） */
export function useCardPreview(): CardPreviewState {
  const ctx = useContext(CardPreviewContext);
  const isReadOnlyPreview = ctx.embedded && !ctx.interactive;
  return {
    ...ctx,
    isReadOnlyPreview,
    canInteract: !isReadOnlyPreview,
    canFreePosition: !ctx.embedded,
  };
}
