// 通用容器卡片整卡拖拽合并协调器（外置自 CardShell，保持存量文件精简）
// 仅在自由拖动整张 container 卡片且指针停留在另一张 container 卡片中央 60% 热区 ≥250ms 时激活合并提示

/** 悬停触发合并提示的最小停留时间（毫秒），防止路过时误亮 */
export const CARD_MERGE_DWELL_MS = 250;

/** 整卡拖放合并悬停广播事件 */
export const CONTAINER_CARD_MERGE_HOVER_EVENT = "td:container-card-merge-hover";

/** 整卡拖放合并松手确认广播事件 */
export const CONTAINER_CARD_MERGE_DROP_EVENT = "td:container-card-merge-drop";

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
