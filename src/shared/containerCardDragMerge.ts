// 通用容器卡片整卡拖拽合并协调器（外置自 CardShell，保持存量文件精简）
// 仅在自由拖动整张 container 卡片且指针停留在另一张 container 卡片中央 60% 热区 ≥250ms 时激活合并提示

import type { CardInstance } from "./types";

/** 悬停触发合并提示的最小停留时间（毫秒），防止路过时误亮（仅保留给兼容 API） */
export const CARD_MERGE_DWELL_MS = 250;

/** 折叠状态下卡片占位高度（用于基准布局合并热区估算） */
const COLLAPSED_CARD_HEIGHT_PX = 44;

/** 整卡拖放合并悬停广播事件 */
export const CONTAINER_CARD_MERGE_HOVER_EVENT = "td:container-card-merge-hover";

/** 整卡拖放合并松手确认广播事件 */
export const CONTAINER_CARD_MERGE_DROP_EVENT = "td:container-card-merge-drop";

/** 当前正在拖动的通用容器卡指针坐标（用于相对拖拽前基准布局判定合并热区） */
let activeDragPointer: {
  sourceCardId: string;
  clientX: number;
  clientY: number;
} | null = null;

/** 记录当前通用卡拖拽指针坐标 */
export function setActiveContainerDragPointer(
  sourceCardId: string,
  clientX: number,
  clientY: number,
): void {
  activeDragPointer = { sourceCardId, clientX, clientY };
}

/** 读取指定通用卡当前的拖拽指针坐标 */
export function getActiveContainerDragPointer(
  sourceCardId: string,
): { clientX: number; clientY: number } | null {
  if (!activeDragPointer || activeDragPointer.sourceCardId !== sourceCardId) {
    return null;
  }
  return {
    clientX: activeDragPointer.clientX,
    clientY: activeDragPointer.clientY,
  };
}

/** 清理通用卡拖拽指针坐标 */
export function clearActiveContainerDragPointer(sourceCardId?: string): void {
  if (!activeDragPointer) {
    return;
  }
  if (!sourceCardId || activeDragPointer.sourceCardId === sourceCardId) {
    activeDragPointer = null;
  }
}

/** 广播整卡合并悬停提示 */
export function emitContainerMergeHover(
  sourceCardId: string,
  targetCardId: string | null,
): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<ContainerCardMergeHoverDetail>(
      CONTAINER_CARD_MERGE_HOVER_EVENT,
      { detail: { sourceCardId, targetCardId } },
    ),
  );
}

/** 广播整卡合并松手确认事件 */
export function emitContainerMergeDrop(
  sourceCardId: string,
  targetCardId: string,
): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<ContainerCardMergeDropDetail>(
      CONTAINER_CARD_MERGE_DROP_EVENT,
      { detail: { sourceCardId, targetCardId } },
    ),
  );
}

/**
 * 基于拖拽开始前的基准卡片快照（baseCards）判定指针是否落在另一张通用卡中央 60% 合并热区。
 * 相比直接读取 DOM 矩形，可彻底避免目标卡片被实时避让推走导致的“追不上目标”问题。
 */
export function findMergeTargetInBaseCards(
  baseCards: CardInstance[],
  sourceCardId: string,
  targetPage: number,
  clientX: number,
  clientY: number,
  viewport: { width: number; height: number },
  resolvePage: (card: CardInstance) => number,
): string | null {
  const vpW = Math.max(viewport.width, 1);
  const vpH = Math.max(viewport.height, 1);
  for (const candidate of baseCards) {
    if (
      candidate.kind !== "container" ||
      candidate.hidden ||
      candidate.id === sourceCardId
    ) {
      continue;
    }
    if (resolvePage(candidate) !== targetPage) {
      continue;
    }
    const rect = {
      left: candidate.desktopLayout.xPct * vpW,
      top:
        candidate.desktopLayout.canvasY ??
        Math.round(candidate.desktopLayout.yPct * vpH),
      width: candidate.desktopLayout.width,
      height: candidate.collapsed
        ? COLLAPSED_CARD_HEIGHT_PX
        : candidate.desktopLayout.height,
    };
    if (isPointInCardCenterMergeZone(rect, clientX, clientY)) {
      return candidate.id;
    }
  }
  return null;
}

export interface ContainerCardMergeHoverDetail {
  sourceCardId: string;
  targetCardId: string | null;
}

export interface ContainerCardMergeDropDetail {
  sourceCardId: string;
  targetCardId: string;
}

/** 判定指针是否落在目标卡片中央 60% 热区（四周各留 20% 给常规位置调整） */
export function isPointInCardCenterMergeZone(
  rect: { left: number; top: number; width: number; height: number },
  clientX: number,
  clientY: number,
): boolean {
  if (rect.width <= 0 || rect.height <= 0) {
    return false;
  }
  const marginX = rect.width * 0.2;
  const marginY = rect.height * 0.2;
  return (
    clientX >= rect.left + marginX &&
    clientX <= rect.left + rect.width - marginX &&
    clientY >= rect.top + marginY &&
    clientY <= rect.top + rect.height - marginY
  );
}

/** 在当前文档中查找指针所在的另一张通用容器卡片 ID */
function findTargetContainerCardId(
  sourceCardId: string,
  clientX: number,
  clientY: number,
): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  const nodes = document.querySelectorAll<HTMLElement>(
    'section[data-td-card="container"][data-card-id]',
  );
  for (const node of nodes) {
    const candidateId = node.dataset.cardId;
    if (!candidateId || candidateId === sourceCardId) {
      continue;
    }
    const rect = node.getBoundingClientRect();
    if (isPointInCardCenterMergeZone(rect, clientX, clientY)) {
      return candidateId;
    }
  }
  return null;
}

/** 创建单次拖拽会话的整卡合并探测器（仅在 container 卡片拖动期间挂载） */
export function createCardMergeDragTracker(sourceCardId: string) {
  let pendingTargetId: string | null = null;
  let activeTargetId: string | null = null;
  let dwellTimer: number | null = null;

  const emitHover = (targetCardId: string | null) => {
    if (typeof window === "undefined") {
      return;
    }
    window.dispatchEvent(
      new CustomEvent<ContainerCardMergeHoverDetail>(
        CONTAINER_CARD_MERGE_HOVER_EVENT,
        { detail: { sourceCardId, targetCardId } },
      ),
    );
  };

  const clearTimer = () => {
    if (dwellTimer !== null && typeof window !== "undefined") {
      window.clearTimeout(dwellTimer);
      dwellTimer = null;
    }
  };

  return {
    update(clientX: number, clientY: number) {
      const hitId = findTargetContainerCardId(sourceCardId, clientX, clientY);
      if (hitId === pendingTargetId) {
        return;
      }
      clearTimer();
      pendingTargetId = hitId;
      if (activeTargetId !== null && activeTargetId !== hitId) {
        activeTargetId = null;
        emitHover(null);
      }
      if (!hitId || typeof window === "undefined") {
        return;
      }
      dwellTimer = window.setTimeout(() => {
        dwellTimer = null;
        if (pendingTargetId === hitId) {
          activeTargetId = hitId;
          emitHover(hitId);
        }
      }, CARD_MERGE_DWELL_MS);
    },
    finish(): string | null {
      clearTimer();
      const confirmed = activeTargetId;
      pendingTargetId = null;
      activeTargetId = null;
      emitHover(null);
      if (confirmed && typeof window !== "undefined") {
        window.dispatchEvent(
          new CustomEvent<ContainerCardMergeDropDetail>(
            CONTAINER_CARD_MERGE_DROP_EVENT,
            { detail: { sourceCardId, targetCardId: confirmed } },
          ),
        );
      }
      return confirmed;
    },
    cancel() {
      clearTimer();
      pendingTargetId = null;
      if (activeTargetId !== null) {
        activeTargetId = null;
        emitHover(null);
      }
    },
  };
}
