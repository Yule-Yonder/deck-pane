// 高频交互帧率合并调度器：将 120Hz/144Hz 鼠标拖拽与缩放事件按显示器刷新率合并，
// 每帧最多触发一次 React 状态更新，并在松手时取消挂起帧避免竞态回跳。

export interface RafThrottled<T extends unknown[]> {
  /** 预约在下一动画帧以最新参数执行回调 */
  schedule: (...args: T) => void;
  /** 立即取消尚未执行的挂起帧 */
  cancel: () => void;
}

/** 创建基于 requestAnimationFrame 的最新值合并节流器 */
export function createRafThrottle<T extends unknown[]>(
  fn: (...args: T) => void,
): RafThrottled<T> {
  let rafId: number | null = null;
  let pendingArgs: T | null = null;

  const cancel = () => {
    if (rafId !== null) {
      if (typeof window !== "undefined" && typeof window.cancelAnimationFrame === "function") {
        window.cancelAnimationFrame(rafId);
      }
      rafId = null;
    }
    pendingArgs = null;
  };

  const schedule = (...args: T) => {
    pendingArgs = args;
    if (typeof window === "undefined" || typeof window.requestAnimationFrame !== "function") {
      const latest = pendingArgs;
      pendingArgs = null;
      if (latest) fn(...latest);
      return;
    }
    if (rafId !== null) return;
    rafId = window.requestAnimationFrame(() => {
      rafId = null;
      const latest = pendingArgs;
      pendingArgs = null;
      if (latest) {
        fn(...latest);
      }
    });
  };

  return { schedule, cancel };
}
