// 桌面悬浮窗口入口挂载文件
import { Component, type ErrorInfo, type ReactNode, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "../index.css";
import { DesktopApp } from "./DesktopApp";

interface ErrorBoundaryState {
  errorMessage: string | null;
}

/** 桌面画布异常兜底边界：防止单个微件报错导致整块透明桌面与悬浮球空白消失 */
class DesktopErrorBoundary extends Component<
  { children: ReactNode },
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { errorMessage: null };

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return {
      errorMessage:
        error instanceof Error
          ? `${error.name}: ${error.message}`
          : String(error),
    };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error("[DeckPaneDesktop] React 渲染异常:", error, info.componentStack);
  }

  render() {
    if (this.state.errorMessage) {
      return (
        <div
          data-hit-region="modal"
          className="fixed bottom-6 right-6 z-[99] max-w-md rounded-2xl border border-rose-400/50 bg-slate-950/90 px-4 py-3 text-xs text-rose-100 shadow-2xl"
        >
          <div className="font-semibold text-rose-300">
            Deck Pane 桌面渲染异常
          </div>
          <div className="mt-1 break-all opacity-90">
            {this.state.errorMessage}
          </div>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="mt-2 rounded-lg bg-rose-500/80 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-rose-500"
          >
            重新加载桌面
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

const rootElement = document.getElementById("root");

if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <DesktopErrorBoundary>
        <DesktopApp />
      </DesktopErrorBoundary>
    </StrictMode>,
  );
}
