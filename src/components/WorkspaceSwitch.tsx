import { useEffect, useMemo, useState } from "react";
import { openSettingsWindow, type LoadedPlugin, type LoadedTheme } from "../shared/ipc";
import { resolveSandboxLayout } from "../shared/sandboxWorkspace";

export function useSandboxWorkspace(
  theme: LoadedTheme, plugins: LoadedPlugin[], enabled: string[], ready: boolean, galleryOpen: boolean,
) {
  const layout = useMemo(() => ready ? resolveSandboxLayout(theme, plugins, enabled) : null,
    [theme, plugins, enabled, ready]);
  const [failure, setFailure] = useState("");
  const [showCards, setShowCards] = useState(false);
  useEffect(() => { setFailure(""); setShowCards(false); }, [layout?.key]);
  useEffect(() => { if (layout && galleryOpen) setShowCards(true); }, [layout, galleryOpen]);
  const visible = !!layout && !showCards && !failure;
  return { layout, failure, setFailure, visible, setShowCards };
}

// 控制入口由宿主持有。即使插件未响应或已收起，也能回原卡片桌面和设置。
export function WorkspaceSwitch({ workspace, hasCards }: {
  workspace: ReturnType<typeof useSandboxWorkspace>;
  hasCards: boolean;
}) {
  if (!workspace.layout) return null;
  const { visible, failure } = workspace;
  const settingsOnly = visible && !hasCards;
  const label = failure ? "重试工作区" : settingsOnly ? "打开设置" : visible ? "查看桌面卡片" : "返回主题工作区";
  return (
    <div data-hit-region="card" className="fixed right-2 top-1/2 z-[72] flex -translate-y-1/2 items-center gap-2">
      {failure && <span role="alert" className="td-modal-surface rounded-lg p-2 text-xs">{failure}</span>}
      <button
        type="button"
        aria-label={label}
        title={label}
        className="td-modal-surface td-border-soft rounded-full border px-2 py-2 text-xs text-[var(--td-text-primary)] shadow-sm"
        onClick={() => {
          if (settingsOnly) { void openSettingsWindow(); return; }
          workspace.setFailure("");
          workspace.setShowCards(visible);
        }}
      >{failure ? "重试" : settingsOnly ? "设置" : visible ? "卡片" : "工作区"}</button>
    </div>
  );
}
