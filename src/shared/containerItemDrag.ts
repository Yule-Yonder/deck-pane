// 通用容器卡片跨卡条目 Pointer Events 拖拽协调器
// 绕开 Windows WebView2 + Tauri dragDropEnabled=true 对 HTML5 draggable 的原生拦截，
// 且与 useNativeFileDrop（系统文件拖入）及单击/双击/多选完全隔离。

/** 启动跨卡条目拖拽的最小指针位移阈值（像素） */
export const CONTAINER_ITEM_DRAG_THRESHOLD_PX = 6;

/** 条目指针拖拽悬停目标卡片广播事件 */
export const CONTAINER_ITEM_DRAG_HOVER_EVENT = "td:container-item-drag-hover";

/** 条目指针拖拽松手投递广播事件 */
export const CONTAINER_ITEM_DRAG_DROP_EVENT = "td:container-item-drag-drop";

export interface ContainerItemDragHoverDetail {
  sourceCardId: string;
  targetCardId: string | null;
}

export interface ContainerItemDragDropDetail {
  sourceCardId: string;
  targetCardId: string;
  itemIds: string[];
}

export interface StartContainerItemDragOptions {
  sourceCardId: string;
  itemIds: string[];
  /** 浮动提示标签文案（如条目名称或“2 项”） */
  label: string;
  startX: number;
  startY: number;
  /** 可选：用于跨透明间隙保持指针事件投递的捕获元素与指针 ID */
  captureEl?: HTMLElement | null;
  pointerId?: number;
}

/** 判定当前指针位置命中的另一张通用容器卡片 ID */
function resolveTargetContainerCardId(
  sourceCardId: string,
  clientX: number,
  clientY: number,
): string | null {
  if (typeof document === "undefined") {
    return null;
  }
  const el = document.elementFromPoint(clientX, clientY);
  const cardEl = el?.closest<HTMLElement>(
    'section[data-td-card="container"][data-card-id]',
  );
  const targetId = cardEl?.dataset.cardId ?? null;
  if (!targetId || targetId === sourceCardId) {
    return null;
  }
  return targetId;
}

/** 创建跟随指针的轻量浮动提示元素（严格复用主题令牌） */
function createGhostElement(label: string, count: number): HTMLDivElement {
  const ghost = document.createElement("div");
  ghost.setAttribute("data-td-item-drag-ghost", "true");
  ghost.className =
    "pointer-events-none fixed left-0 top-0 z-[9999] px-2.5 py-1 rounded-full border td-border-soft td-modal-surface shadow-lg text-[11px] font-medium text-[var(--td-text-primary)] whitespace-nowrap";
  ghost.textContent = count > 1 ? `移动 ${count} 项` : `移动「${label}」`;
  document.body.appendChild(ghost);
  return ghost;
}

/** 广播悬停状态变化 */
function emitHover(sourceCardId: string, targetCardId: string | null): void {
  if (typeof window === "undefined") {
    return;
  }
  window.dispatchEvent(
    new CustomEvent<ContainerItemDragHoverDetail>(
      CONTAINER_ITEM_DRAG_HOVER_EVENT,
      { detail: { sourceCardId, targetCardId } },
    ),
  );
}

/** 在 window 上挂载单次跨卡条目指针拖拽会话 */
export function startContainerItemPointerDrag({
  sourceCardId,
  itemIds,
  label,
  startX,
  startY,
  captureEl,
  pointerId,
}: StartContainerItemDragOptions): void {
  if (typeof window === "undefined" || typeof document === "undefined" || itemIds.length === 0) {
    return;
  }

  let activated = false;
  let captured = false;
  let activeTargetId: string | null = null;
  let ghost: HTMLDivElement | null = null;

  const updateGhostPosition = (x: number, y: number) => {
    if (!ghost) {
      return;
    }
    ghost.style.transform = `translate3d(${Math.round(x + 12)}px, ${Math.round(y + 12)}px, 0)`;
  };

  const suppressNextClick = () => {
    const swallow = (evt: MouseEvent) => {
      // 仅吞掉被拖条目自身紧随 pointerup 产生的误触发 click，不影响其他按钮（如“多选”）
      if (captureEl && evt.target instanceof Node && !captureEl.contains(evt.target)) {
        return;
      }
      evt.preventDefault();
      evt.stopPropagation();
    };
    window.addEventListener("click", swallow, { capture: true, once: true });
    window.setTimeout(() => {
      window.removeEventListener("click", swallow, { capture: true });
    }, 0);
  };

  const cleanup = () => {
    window.removeEventListener("pointermove", onPointerMove);
    window.removeEventListener("pointerup", onPointerUp);
    window.removeEventListener("pointercancel", onCancel);
    window.removeEventListener("keydown", onKeyDown);
    if (captured && captureEl && pointerId !== undefined) {
      try {
        captureEl.releasePointerCapture?.(pointerId);
      } catch {
        // 指针已提前释放时忽略
      }
      captured = false;
    }
    if (ghost) {
      ghost.remove();
      ghost = null;
    }
    if (activeTargetId !== null) {
      activeTargetId = null;
      emitHover(sourceCardId, null);
    }
  };

  const onPointerMove = (evt: PointerEvent) => {
    const dx = evt.clientX - startX;
    const dy = evt.clientY - startY;
    if (!activated) {
      if (Math.hypot(dx, dy) < CONTAINER_ITEM_DRAG_THRESHOLD_PX) {
        return;
      }
      activated = true;
      if (captureEl && pointerId !== undefined && typeof captureEl.setPointerCapture === "function") {
        try {
          captureEl.setPointerCapture(pointerId);
          captured = true;
        } catch {
          // 测试环境或无效 pointerId 时退化为 window 监听
        }
      }
      ghost = createGhostElement(label, itemIds.length);
      document.getSelection()?.removeAllRanges();
    }
    updateGhostPosition(evt.clientX, evt.clientY);
    const nextTargetId = resolveTargetContainerCardId(
      sourceCardId,
      evt.clientX,
      evt.clientY,
    );
    if (nextTargetId !== activeTargetId) {
      activeTargetId = nextTargetId;
      emitHover(sourceCardId, nextTargetId);
    }
  };

  const onPointerUp = (evt: PointerEvent) => {
    const dropTargetId = activated
      ? resolveTargetContainerCardId(sourceCardId, evt.clientX, evt.clientY)
      : null;
    const wasActivated = activated;
    cleanup();
    if (!wasActivated) {
      return;
    }
    // 拖动松手后吞掉紧随其后的 click，避免误触发单击打开或取消多选
    suppressNextClick();
    if (dropTargetId) {
      window.dispatchEvent(
        new CustomEvent<ContainerItemDragDropDetail>(
          CONTAINER_ITEM_DRAG_DROP_EVENT,
          {
            detail: {
              sourceCardId,
              targetCardId: dropTargetId,
              itemIds,
            },
          },
        ),
      );
    }
  };

  const onCancel = () => {
    cleanup();
  };

  const onKeyDown = (evt: KeyboardEvent) => {
    if (evt.key === "Escape") {
      evt.preventDefault();
      cleanup();
    }
  };

  window.addEventListener("pointermove", onPointerMove);
  window.addEventListener("pointerup", onPointerUp);
  window.addEventListener("pointercancel", onCancel);
  window.addEventListener("keydown", onKeyDown);
}
