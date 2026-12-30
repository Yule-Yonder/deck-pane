import { useEffect, useMemo, useState } from "react";
import { type LoadedPlugin, type LoadedTheme } from "../shared/ipc";
import { resolveSandboxLayout } from "../shared/sandboxWorkspace";

export function useSandboxWorkspace(
  theme: LoadedTheme, plugins: LoadedPlugin[], enabled: string[], ready: boolean, galleryOpen: boolean,
) {
  const layout = useMemo(() => ready ? resolveSandboxLayout(theme, plugins, enabled) : null,
    [theme, plugins, enabled, ready]);
  const [failure, setFailure] = useState("");
  const [showCards, setShowCards] = useState(false);
  useEffect(() => { setFailure(""); setShowCards(false); }, [layout?.key]);
  // 方案 A 下打开新建画廊直接叠在工作区舞台上方，不再踢回经典桌面。
  void galleryOpen;
  const visible = !!layout && !showCards && !failure;
  return { layout, failure, setFailure, visible, setShowCards };
}

/** 仅在沙箱加载失败或 10 秒超时回退时展示恢复条，不再放置常驻「卡片」切换按钮。 */
export function WorkspaceSwitch({ workspace }: {
  workspace: ReturnType<typeof useSandboxWorkspace>;
  hasCards?: boolean;
}) {
  if (!workspace.layout || !workspace.failure) return null;
  return (
    <div
      data-hit-region="modal"
      role="alert"
      className="fixed top-4 left-1/2 z-[88] flex -translate-x-1/2 items-center gap-2 rounded-xl border td-border-soft td-modal-surface px-3.5 py-2 text-xs text-[var(--td-text-primary)] shadow-lg"
    >
      <span>{workspace.failure}</span>
      <button
        type="button"
        aria-label="重试工作区"
        className="td-surface-tab rounded-lg px-2.5 py-1 text-xs font-medium"
        onClick={() => {
          workspace.setFailure("");
          workspace.setShowCards(false);
        }}
      >
        重试
      </button>
    </div>
  );
}
