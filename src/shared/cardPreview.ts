// 卡片内嵌预览上下文：卡栈缩略层 / hover 完整卡浮层复用宿主真实卡片组件时，
// 让 CardShell 采用内嵌模式（不 fixed 定位、不挂拖拽/缩放）；interactive 表示 hover 放大预览，
// 此时恢复头部操作区（卡片设置/未读徽标等 extraHeaderActions 与卡片菜单），缩略层维持只读隐藏。
import { createContext, useContext } from "react";

export interface CardPreviewContextValue {
  /** 是否处于内嵌预览（卡栈缩略 / hover 完整卡） */
  embedded: boolean;
  /** 是否为可交互的 hover 放大预览；缩略层为 false/缺省 */
  interactive?: boolean;
}

const DEFAULT_PREVIEW: CardPreviewContextValue = { embedded: false, interactive: false };

const CardPreviewContext = createContext<CardPreviewContextValue>(DEFAULT_PREVIEW);

export const CardPreviewProvider = CardPreviewContext.Provider;

/** 读取当前卡片是否处于只读预览场景 */
export function useCardPreview(): CardPreviewContextValue {
  return useContext(CardPreviewContext);
}
