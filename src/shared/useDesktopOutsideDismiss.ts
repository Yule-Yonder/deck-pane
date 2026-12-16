// 桌面透明穿透窗口下的弹出菜单统一外部点击收起 Hook（捕获阶段 mousedown + window blur + 原生穿透区外部点击 + Esc）
import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import * as ipc from "./ipc";

/** DesktopApp 将底层物理坐标换算为视口逻辑坐标后广播的窗口级外部点击事件名 */
export const DESKTOP_OUTSIDE_CLICK_EVENT = "deck:desktop-outside-click";

export interface DesktopOutsideClickDetail {
  clientX: number;
  clientY: number;
  /** true 表示点击落在覆盖于桌面之上的其他应用窗口上，无条件视为外部点击 */
  occluded: boolean;
}

let activeOutsideWatchers = 0;
let outsideWatchInFlight = false;
let lastDispatchedOutsideWatch: boolean | null = null;
let pendingOutsideWatchTarget: boolean | null = null;

/** 模块级活跃浮层栈（后入栈在栈顶），用于嵌套浮层按 Escape 时逐层关闭 */
let nextDismissId = 1;
const activeDismissStack: number[] = [];

function dispatchOutsideClickWatch(armed: boolean): void {
  let result: unknown;
  try {
    const fn = (ipc as Record<string, unknown>).setDesktopOutsideClickWatch;
    if (typeof fn !== "function") {
      return;
    }
    result = (fn as (value: boolean) => Promise<void> | void)(armed);
  } catch {
    // 兼容局部 vi.mock("../shared/ipc") 未导出该命令的既有测试
    return;
  }

  outsideWatchInFlight = true;
  lastDispatchedOutsideWatch = armed;
  Promise.resolve(result)
    .catch(() => {
      // IPC 失败时清空已知状态并静默兜底，防止 Unhandled Rejection
      lastDispatchedOutsideWatch = null;
    })
    .finally(() => {
      outsideWatchInFlight = false;
      if (pendingOutsideWatchTarget !== null) {
        const next = pendingOutsideWatchTarget;
        pendingOutsideWatchTarget = null;
        if (next !== lastDispatchedOutsideWatch) {
          dispatchOutsideClickWatch(next);
        }
      }
    });
}

function invokeOutsideClickWatch(armed: boolean): void {
  if (outsideWatchInFlight) {
    // 若当前已有在途 IPC，仅记录最新目标状态，待上一笔完成后按序补发，彻底消除乱序竞态
    pendingOutsideWatchTarget = armed;
    return;
  }
  dispatchOutsideClickWatch(armed);
}

function retainOutsideClickWatch(): () => void {
  activeOutsideWatchers += 1;
  if (activeOutsideWatchers === 1) {
    invokeOutsideClickWatch(true);
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    activeOutsideWatchers = Math.max(0, activeOutsideWatchers - 1);
    if (activeOutsideWatchers === 0) {
      invokeOutsideClickWatch(false);
    }
  };
}

/**
 * 判断视口逻辑坐标是否落在容器自身或其任意带 data-hit-region 的浮层子元素内
 * （兼容 position: absolute 溢出于锚点容器之外的弹出面板）
 */
function isPointInsideContainer(
  container: HTMLElement,
  clientX: number,
  clientY: number,
): boolean {
  const candidates: HTMLElement[] = [
    container,
    ...Array.from(container.querySelectorAll<HTMLElement>("[data-hit-region]")),
  ];
  for (const el of candidates) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (
      clientX >= rect.left &&
      clientX <= rect.right &&
      clientY >= rect.top &&
      clientY <= rect.bottom
    ) {
      return true;
    }
  }
  return false;
}

export interface UseDesktopOutsideDismissOptions {
  /** 是否处于展开态；false 时零监听且不激活原生外部点击广播 */
  active: boolean;
  /** 弹出菜单根锚点容器引用 */
  containerRef: RefObject<HTMLElement | null>;
  /** 外部点击、窗口失焦或按 Esc 时触发的收起回调 */
  onDismiss: () => void;
  /** 是否响应 Escape 键收起，默认 true（例如内联重命名输入框聚焦时可临时置 false） */
  closeOnEscape?: boolean;
}

/**
 * 为桌面透明穿透窗口中的非模态弹出菜单提供完整外部收起闭环：
 * 1. DOM 捕获阶段 mousedown：防止桌面其他卡片内部 stopPropagation 拦截；
 * 2. window blur：点击插件 iframe、任务栏或切到其他应用窗口时立即收起；
 * 3. 原生 desktop:outside-click 桥接事件：点击空白穿透桌面或桌面图标时立即收起；
 * 4. 可选 Escape 键盘关闭。
 */
export function useDesktopOutsideDismiss({
  active,
  containerRef,
  onDismiss,
  closeOnEscape = true,
}: UseDesktopOutsideDismissOptions): void {
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const closeOnEscapeRef = useRef(closeOnEscape);
  closeOnEscapeRef.current = closeOnEscape;

  useEffect(() => {
    if (!active) {
      return;
    }

    const releaseWatch = retainOutsideClickWatch();
    const dismissId = nextDismissId;
    nextDismissId += 1;
    activeDismissStack.push(dismissId);

    const handleMouseDown = (evt: MouseEvent) => {
      const container = containerRef.current;
      if (container && !container.contains(evt.target as Node)) {
        onDismissRef.current();
      }
    };

    const handleWindowBlur = () => {
      onDismissRef.current();
    };

    const handleNativeOutsideClick = (evt: Event) => {
      const detail = (evt as CustomEvent<DesktopOutsideClickDetail | undefined>).detail;
      const container = containerRef.current;
      if (
        detail &&
        !detail.occluded &&
        container &&
        Number.isFinite(detail.clientX) &&
        Number.isFinite(detail.clientY) &&
        isPointInsideContainer(container, detail.clientX, detail.clientY)
      ) {
        // 防展开首帧 hit-region 尚未回传 Rust 时的竞态误关
        return;
      }
      onDismissRef.current();
    };

    const handleKeyDown = (evt: KeyboardEvent) => {
      if (evt.key !== "Escape" || evt.defaultPrevented || !closeOnEscapeRef.current) {
        return;
      }
      // 仅由最顶层活跃浮层消费 Escape，防止多浮层嵌套时按一次全部关闭
      if (activeDismissStack[activeDismissStack.length - 1] !== dismissId) {
        return;
      }
      evt.preventDefault();
      evt.stopPropagation();
      onDismissRef.current();
    };

    document.addEventListener("mousedown", handleMouseDown, true);
    window.addEventListener("blur", handleWindowBlur);
    window.addEventListener(DESKTOP_OUTSIDE_CLICK_EVENT, handleNativeOutsideClick);
    window.addEventListener("keydown", handleKeyDown);

    return () => {
      const idx = activeDismissStack.lastIndexOf(dismissId);
      if (idx >= 0) {
        activeDismissStack.splice(idx, 1);
      }
      releaseWatch();
      document.removeEventListener("mousedown", handleMouseDown, true);
      window.removeEventListener("blur", handleWindowBlur);
      window.removeEventListener(DESKTOP_OUTSIDE_CLICK_EVENT, handleNativeOutsideClick);
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [active, containerRef]);
}
