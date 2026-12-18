// 卡栈真实卡片渲染适配：复用宿主真实 CardContent / CardShell（内嵌模式），
// 缩略层为只读视觉层；hover 放大浮层为可交互实例（真实回调 + 可点击/输入/滚动内容）。
import { useEffect, useMemo, useRef } from "react";
import type { CardInstance, DesktopRect, DockEdge } from "../shared/types";
import type { LoadedPlugin } from "../shared/ipc";
import { CardPreviewProvider } from "../shared/cardPreview";
import { TodoSourcesProvider } from "../shared/todoSources";
import { CardContent } from "./CardContent";

const NOOP_UPDATE_CARD = (_next: CardInstance) => {};
const NOOP_DELETE_CARD = (_cardId: string) => {};

export interface CardStackRealCardProps {
  card: CardInstance;
  /** 全部卡片（供 TodoSourcesProvider 与提醒/待办跨卡聚合使用） */
  cards: CardInstance[];
  plugins: LoadedPlugin[];
  enabledPluginIds?: string[];
  dockEdge: DockEdge;
  themeTokens: Record<string, string>;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
  /** 是否可交互：缩略层保持只读 inert/no-op，hover 放大浮层传入 true 接入真实交互回调 */
  interactive?: boolean;
  onUpdateCard?: (next: CardInstance) => void;
  onUpdateLayout?: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard?: (cardId: string) => void;
  onSplitOrganizer?: (card: CardInstance, kinds: string[]) => void;
  onModalOpenChange?: (open: boolean) => void;
  /** 预览画布尺寸（px）；缩略层用固定画布再由外层 CSS scale，hover 浮层用完整尺寸 */
  width: number;
  height: number;
}

/**
 * 卡栈内嵌真实卡片。
 * 默认（缩略层）：外层 CSS 设为 pointer-events:none 并设置 inert，只承载视觉，不抢卡栈交互；
 * interactive=true（hover 放大浮层）：解除 inert/指针拦截，接入真实回调与弹窗状态上报。
 */
export function CardStackRealCard({
  card,
  cards,
  plugins,
  enabledPluginIds,
  dockEdge,
  themeTokens,
  layoutLocked,
  singleClickOpen = false,
  interactive = false,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
  onSplitOrganizer,
  onModalOpenChange,
  width,
  height,
}: CardStackRealCardProps) {
  const scopeRef = useRef<HTMLDivElement>(null);
  // 缩略层只读、hover 放大预览可交互：把 interactive 传给 CardShell，恢复头部操作区
  const previewContext = useMemo(
    () => ({ embedded: true, interactive }),
    [interactive],
  );
  const noopUpdateLayout = useMemo(
    () => (_cardId: string, _layout: DesktopRect, _persist: boolean) => {},
    [],
  );
  const updateCard = interactive ? (onUpdateCard ?? NOOP_UPDATE_CARD) : NOOP_UPDATE_CARD;
  const updateLayout = interactive ? (onUpdateLayout ?? noopUpdateLayout) : noopUpdateLayout;
  const deleteCard = interactive ? (onDeleteCard ?? NOOP_DELETE_CARD) : NOOP_DELETE_CARD;

  useEffect(() => {
    const node = scopeRef.current;
    if (node) {
      // 缩略层阻止键盘聚焦和输入事件；放大浮层恢复真实交互
      node.inert = !interactive;
    }
  }, [interactive]);

  return (
    <div
      ref={scopeRef}
      className={`mr-real-card-scope${interactive ? " is-interactive" : ""}`}
      data-preview-card-id={card.id}
      data-interactive={interactive ? "true" : "false"}
      aria-hidden={interactive ? undefined : "true"}
      style={{ width: `${width}px`, height: `${height}px` }}
    >
      <CardPreviewProvider value={previewContext}>
        <TodoSourcesProvider cards={cards}>
          <CardContent
            card={card}
            plugins={plugins}
            enabledPluginIds={enabledPluginIds}
            dockEdge={dockEdge}
            themeTokens={themeTokens}
            layoutLocked={layoutLocked}
            singleClickOpen={singleClickOpen}
            variant="desktop"
            onModalOpenChange={interactive ? onModalOpenChange : undefined}
            onSplitOrganizer={interactive ? onSplitOrganizer : undefined}
            onUpdateCard={updateCard}
            onUpdateLayout={updateLayout}
            onDeleteCard={deleteCard}
          />
        </TodoSourcesProvider>
      </CardPreviewProvider>
    </div>
  );
}
