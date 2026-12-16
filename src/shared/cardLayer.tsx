// 桌面卡片层级栈与分页上下文：置顶层级、右栏分页坐标基准、安全边距与实时拖拽/缩放协作回调
import { createContext, useCallback, useContext, useMemo } from "react";
import type { RelativeHitShape } from "./hitShapes";
import type { SafeInsets } from "./layoutTokens";

export interface CardLayerContextValue {
  /** 获取指定卡片当前 z-index；未提供时回退默认层级 */
  getCardZIndex: (cardId: string) => number | undefined;
  /** 将指定卡片提升至所有桌面卡片最上层 */
  bringToFront: (cardId: string) => void;
  /** 右栏分页视口左边界（px），供绝对定位卡片换算页内偏移 */
  paneLeftPx?: number;
  /** 桌面安全边距（含顶部环境时钟/底部胶囊控制岛避让），确保手拖/缩放与自动布局共用同一坐标系 */
  safeInsets?: SafeInsets;
  /** 当前正在拖动位置的卡片 ID（用于让其他卡片平滑过渡让位，拖动卡本身保持零延迟跟手） */
  draggingCardId?: string | null;
  /** 当前处于“空间不足无法放下、松手将弹回原位”状态的拖动卡 ID */
  dragInvalidCardId?: string | null;
  /** 当前总页数（桌面分页态提供） */
  pageCount?: number;
  /** 允许的最大页数上限 */
  maxPages?: number;
  /** 当前所在页码（0-based） */
  currentPage?: number;
  /** 判断卡片是否属于左侧固定区（固定卡不显示「移动到页面」菜单） */
  isFixedCard?: (cardId: string) => boolean;
  /** 将卡片移动到指定页（可超过当前 pageCount - 1 以自动新建页，至多 maxPages - 1） */
  onMoveCardToPage?: (cardId: string, targetPage: number) => void;
  /** 拖拽卡片靠近左右边缘时的视觉提示回调 */
  onDragEdgeHint?: (edge: "prev" | "next" | null) => void;
  /** 拖拽卡片靠近边缘停留达到阈值后触发的自动翻页回调，返回是否成功切页 */
  onDragEdgeFlip?: (direction: -1 | 1) => boolean;
  /** 异形卡片通过 Bridge 上报自定义相对命中几何形状时触发 */
  onShapedHitChange?: (cardId: string, shapes: RelativeHitShape[]) => void;
  /** 缩放硬阻挡回调：传入上一合法跨度与期望跨度，返回不与同页邻居重叠的合法跨度 */
  resolveResizeBounds?: (
    cardId: string,
    prevSpan: { colSpan: number; rowSpan: number },
    desiredSpan: { colSpan: number; rowSpan: number },
    limits: {
      minSpan: { colSpan: number; rowSpan: number };
      maxSpan: { colSpan: number; rowSpan: number };
    },
  ) => { colSpan: number; rowSpan: number };
}

const DEFAULT_CONTEXT: CardLayerContextValue = {
  getCardZIndex: () => undefined,
  bringToFront: () => {},
};

const CardLayerContext = createContext<CardLayerContextValue>(DEFAULT_CONTEXT);

export const CardLayerProvider = CardLayerContext.Provider;

/**
 * 读取当前卡片对应的层级、置顶及桌面分页能力
 */
export function useCardLayer(cardId: string) {
  const ctx = useContext(CardLayerContext);
  const {
    getCardZIndex,
    bringToFront: ctxBringToFront,
    paneLeftPx = 0,
    safeInsets,
    draggingCardId = null,
    dragInvalidCardId,
    pageCount = 1,
    maxPages = 4,
    currentPage = 0,
    isFixedCard,
    onMoveCardToPage: ctxMoveCardToPage,
    onDragEdgeHint: ctxDragEdgeHint,
    onDragEdgeFlip: ctxDragEdgeFlip,
    onShapedHitChange: ctxShapedHitChange,
    resolveResizeBounds: ctxResolveResizeBounds,
  } = ctx;

  const isFixed = isFixedCard ? isFixedCard(cardId) : false;
  const zIndex = getCardZIndex(cardId);
  const isDragInvalid = dragInvalidCardId === cardId;

  const bringToFront = useCallback(
    () => ctxBringToFront(cardId),
    [ctxBringToFront, cardId],
  );

  const onMoveCardToPage = useMemo(
    () =>
      !isFixed && ctxMoveCardToPage
        ? (targetPage: number) => ctxMoveCardToPage(cardId, targetPage)
        : undefined,
    [isFixed, ctxMoveCardToPage, cardId],
  );

  const onDragEdgeHint = !isFixed ? ctxDragEdgeHint : undefined;
  const onDragEdgeFlip = !isFixed ? ctxDragEdgeFlip : undefined;

  const onShapedHitChange = useMemo(
    () =>
      ctxShapedHitChange
        ? (shapes: RelativeHitShape[]) => ctxShapedHitChange(cardId, shapes)
        : undefined,
    [ctxShapedHitChange, cardId],
  );

  const resolveResizeBounds = useMemo(
    () =>
      ctxResolveResizeBounds
        ? (
            prevSpan: { colSpan: number; rowSpan: number },
            desiredSpan: { colSpan: number; rowSpan: number },
            limits: {
              minSpan: { colSpan: number; rowSpan: number };
              maxSpan: { colSpan: number; rowSpan: number };
            },
          ) => ctxResolveResizeBounds(cardId, prevSpan, desiredSpan, limits)
        : undefined,
    [ctxResolveResizeBounds, cardId],
  );

  return useMemo(
    () => ({
      zIndex,
      bringToFront,
      paneLeftPx,
      safeInsets,
      draggingCardId,
      isDragInvalid,
      isFixed,
      pageCount,
      maxPages,
      currentPage,
      onMoveCardToPage,
      onDragEdgeHint,
      onDragEdgeFlip,
      onShapedHitChange,
      resolveResizeBounds,
    }),
    [
      zIndex,
      bringToFront,
      paneLeftPx,
      safeInsets,
      draggingCardId,
      isDragInvalid,
      isFixed,
      pageCount,
      maxPages,
      currentPage,
      onMoveCardToPage,
      onDragEdgeHint,
      onDragEdgeFlip,
      onShapedHitChange,
      resolveResizeBounds,
    ],
  );
}
