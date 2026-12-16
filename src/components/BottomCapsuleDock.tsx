// 桌面底部居中胶囊控制岛（Theme Pack v2 原生 Chrome 原语：页码胶囊、快速全折叠、环境时钟开关与主题/布局控制，零 backdrop-filter）
import { useCallback, useRef, useState } from "react";
import {
  ChevronDown,
  Clock,
  Eye,
  EyeOff,
  FoldVertical,
  Grid,
  Palette,
  Plus,
  Settings,
  UnfoldVertical,
} from "lucide-react";
import { MAX_DESKTOP_PAGES } from "../shared/pagination";
import type { PageThumb } from "../shared/pageThumbs";
import { useDesktopOutsideDismiss } from "../shared/useDesktopOutsideDismiss";

interface BottomCapsuleDockProps {
  currentPage: number;
  pageCount: number;
  pageNames: Record<string, string>;
  pageCardCounts: number[];
  pageThumbs: PageThumb[];
  canRemoveCurrentPage: boolean;
  allCardsHidden: boolean;
  allCardsCollapsed: boolean;
  ambientClockEnabled: boolean;
  onPageChange: (page: number) => void;
  onAddPage: () => void;
  onRemovePage: () => void;
  onToggleCollapseAll: () => void;
  onToggleHideAll: () => void;
  onToggleAmbientClock: () => void;
  onNewCard: () => void;
  onCycleTheme: () => void;
  onAlignDesktop: () => void;
  onResetRecommendedSizes?: () => void;
  onOpenSettings: () => void;
}

export function BottomCapsuleDock({
  currentPage,
  pageCount,
  pageNames,
  pageCardCounts,
  pageThumbs,
  canRemoveCurrentPage,
  allCardsHidden,
  allCardsCollapsed,
  ambientClockEnabled,
  onPageChange,
  onAddPage,
  onRemovePage,
  onToggleCollapseAll,
  onToggleHideAll,
  onToggleAmbientClock,
  onNewCard,
  onCycleTheme,
  onAlignDesktop,
  onResetRecommendedSizes,
  onOpenSettings,
}: BottomCapsuleDockProps) {
  const [minimized, setMinimized] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [hoverPage, setHoverPage] = useState<number | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  const closeMorePopover = useCallback(() => {
    setMoreOpen(false);
  }, []);

  useDesktopOutsideDismiss({
    active: moreOpen,
    containerRef: rootRef,
    onDismiss: closeMorePopover,
  });

  const handleWheel = (event: React.WheelEvent) => {
    if (pageCount <= 1 || Math.abs(event.deltaY) < 6) return;
    event.preventDefault();
    const delta = event.deltaY > 0 ? 1 : -1;
    const next = (currentPage + delta + pageCount) % pageCount;
    onPageChange(next);
  };

  if (minimized) {
    return (
      <div
        ref={rootRef}
        data-testid="bottom-capsule-dock"
        data-dock-minimized="true"
        data-hit-region="orb"
        className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[70]"
      >
        <button
          type="button"
          data-testid="dock-expand-pill"
          aria-label="展开底部控制岛"
          title="展开底部控制岛"
          onClick={() => setMinimized(false)}
          style={{
            backgroundColor: "var(--td-card-bg)",
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-primary)",
            boxShadow: "0 10px 28px rgb(0 0 0 / 0.28)",
          }}
          className="h-7 px-3 rounded-full border flex items-center gap-1.5 text-[0.6875rem] font-medium cursor-pointer transition-transform hover:scale-[1.03]"
        >
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--td-accent)]" />
          <span className="tabular-nums">
            {currentPage + 1}/{pageCount}
          </span>
        </button>
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-testid="bottom-capsule-dock"
      data-dock-minimized="false"
      data-hit-region="orb"
      onWheel={handleWheel}
      className="fixed bottom-4 left-1/2 -translate-x-1/2 z-[70] flex flex-col items-center gap-2 max-w-[94vw]"
    >
      {hoverPage !== null && pageThumbs[hoverPage] && !moreOpen && (
        <div
          data-testid="dock-page-preview"
          data-hit-region="modal"
          style={{
            backgroundColor: "rgb(var(--td-card-rgb) / 0.92)",
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-primary)",
            boxShadow: "0 12px 28px rgb(0 0 0 / 0.28)",
          }}
          className="rounded-2xl border p-2 w-[136px] td-dock-popover-enter pointer-events-none"
        >
          <div className="flex items-center justify-between text-[0.625rem] font-medium mb-1">
            <span className="truncate">
              {pageNames[String(hoverPage)]?.trim() || `工作区 ${hoverPage + 1}`}
            </span>
            <span className="tabular-nums text-[var(--td-text-muted)] shrink-0 ml-1">
              {pageCardCounts[hoverPage] ?? 0} 卡
            </span>
          </div>
          <svg
            viewBox="0 0 100 62"
            width="100%"
            height="64"
            aria-hidden="true"
            className="rounded-lg td-surface-item"
          >
            {pageThumbs[hoverPage]?.rects.map((r, i) => (
              <rect
                key={i}
                x={r.x}
                y={r.y}
                width={r.width}
                height={r.height}
                rx="1.5"
                fill="var(--td-accent)"
                fillOpacity="0.28"
                stroke="var(--td-accent)"
                strokeOpacity="0.55"
                strokeWidth="0.6"
              />
            ))}
          </svg>
        </div>
      )}

      {moreOpen && (
        <div
          data-testid="dock-more-popover"
          data-hit-region="modal"
          style={{
            backgroundColor: "rgb(var(--td-card-rgb) / 0.92)",
            borderColor: "var(--td-card-border)",
            color: "var(--td-text-primary)",
            boxShadow: "0 14px 32px rgb(0 0 0 / 0.3)",
          }}
          className="rounded-2xl border p-1.5 flex items-center gap-1 text-[0.6875rem] td-dock-popover-enter"
        >
          <button
            type="button"
            data-testid="dock-action-new-card"
            onClick={() => {
              setMoreOpen(false);
              onNewCard();
            }}
            className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover flex items-center gap-1 cursor-pointer"
          >
            <Plus size={13} />
            <span>新建卡片</span>
          </button>
          <button
            type="button"
            data-testid="dock-action-align"
            onClick={() => {
              setMoreOpen(false);
              onAlignDesktop();
            }}
            className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover flex items-center gap-1 cursor-pointer"
          >
            <Grid size={13} />
            <span>整理布局</span>
          </button>
          {onResetRecommendedSizes && (
            <button
              type="button"
              data-testid="dock-action-reset-sizes"
              onClick={() => {
                setMoreOpen(false);
                onResetRecommendedSizes();
              }}
              className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover flex items-center gap-1 cursor-pointer"
            >
              <Grid size={13} />
              <span>恢复推荐尺寸</span>
            </button>
          )}
          <button
            type="button"
            data-testid="dock-action-cycle-theme"
            onClick={() => {
              setMoreOpen(false);
              onCycleTheme();
            }}
            className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover flex items-center gap-1 cursor-pointer"
          >
            <Palette size={13} />
            <span>切换主题</span>
          </button>
          {pageCount < MAX_DESKTOP_PAGES && (
            <button
              type="button"
              data-testid="dock-action-add-page"
              onClick={() => {
                setMoreOpen(false);
                onAddPage();
              }}
              className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover cursor-pointer"
            >
              ＋新页
            </button>
          )}
          {canRemoveCurrentPage && (
            <button
              type="button"
              data-testid="dock-action-remove-page"
              onClick={() => {
                setMoreOpen(false);
                onRemovePage();
              }}
              className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover text-[var(--td-danger)] cursor-pointer"
            >
              删空页
            </button>
          )}
          <button
            type="button"
            data-testid="dock-action-settings"
            onClick={() => {
              setMoreOpen(false);
              onOpenSettings();
            }}
            className="px-2.5 py-1.5 rounded-xl hover:td-surface-hover flex items-center gap-1 cursor-pointer"
          >
            <Settings size={13} />
            <span>设置</span>
          </button>
        </div>
      )}

      <div
        style={{
          backgroundColor: "rgb(var(--td-card-rgb) / 0.84)",
          borderColor: "var(--td-card-border)",
          color: "var(--td-text-primary)",
          boxShadow: "0 12px 32px rgb(0 0 0 / 0.3)",
        }}
        className="flex items-center gap-1 rounded-full border px-2 py-1.5 text-[0.75rem]"
      >
        <div className="flex items-center gap-1 overflow-x-auto max-w-[54vw]">
          {Array.from({ length: pageCount }, (_, idx) => {
            const active = idx === currentPage;
            const label = pageNames[String(idx)]?.trim() || `工作区 ${idx + 1}`;
            return (
              <button
                key={idx}
                type="button"
                data-testid={`dock-page-${idx}`}
                aria-current={active ? "page" : undefined}
                onMouseEnter={() => setHoverPage(idx)}
                onMouseLeave={() => setHoverPage((prev) => (prev === idx ? null : prev))}
                onClick={() => onPageChange(idx)}
                style={
                  active
                    ? {
                        backgroundColor: "var(--td-text-primary)",
                        color: "var(--td-on-accent)",
                      }
                    : undefined
                }
                className={`px-3 py-1 rounded-full font-medium transition-colors whitespace-nowrap cursor-pointer ${
                  active
                    ? "shadow-sm"
                    : "text-[var(--td-text-secondary)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
                }`}
              >
                <span className="tabular-nums mr-1 opacity-75">{idx + 1}</span>
                <span>{label}</span>
              </button>
            );
          })}
        </div>

        <span
          aria-hidden="true"
          style={{ backgroundColor: "var(--td-card-border)" }}
          className="h-4 w-px mx-1 shrink-0 opacity-60"
        />

        <button
          type="button"
          data-testid="dock-toggle-collapse-all"
          title={allCardsCollapsed ? "展开全部卡片" : "一键折叠全部卡片"}
          aria-label={allCardsCollapsed ? "展开全部卡片" : "一键折叠全部卡片"}
          aria-pressed={allCardsCollapsed}
          onClick={onToggleCollapseAll}
          className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
            allCardsCollapsed
              ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
              : "text-[var(--td-text-secondary)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
          }`}
        >
          {allCardsCollapsed ? <UnfoldVertical size={14} /> : <FoldVertical size={14} />}
        </button>

        <button
          type="button"
          data-testid="dock-toggle-hide-all"
          title={allCardsHidden ? "恢复显示桌面卡片" : "暂隐全部卡片看壁纸"}
          aria-label={allCardsHidden ? "恢复显示桌面卡片" : "暂隐全部卡片看壁纸"}
          aria-pressed={allCardsHidden}
          onClick={onToggleHideAll}
          className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
            allCardsHidden
              ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
              : "text-[var(--td-text-secondary)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
          }`}
        >
          {allCardsHidden ? <Eye size={14} /> : <EyeOff size={14} />}
        </button>

        <button
          type="button"
          data-testid="dock-toggle-ambient"
          title={ambientClockEnabled ? "隐藏桌面居中时钟" : "显示桌面居中时钟"}
          aria-label={ambientClockEnabled ? "隐藏桌面居中时钟" : "显示桌面居中时钟"}
          aria-pressed={ambientClockEnabled}
          onClick={onToggleAmbientClock}
          className={`w-7 h-7 rounded-full flex items-center justify-center cursor-pointer transition-colors ${
            ambientClockEnabled
              ? "text-[var(--td-accent)] hover:td-surface-hover"
              : "text-[var(--td-text-secondary)] hover:td-surface-hover hover:text-[var(--td-text-primary)]"
          }`}
        >
          <Clock size={14} />
        </button>

        <button
          type="button"
          data-testid="dock-more-toggle"
          title="更多控制（新建、重排、换主题、设置）"
          aria-label="更多控制"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((prev) => !prev)}
          className="w-7 h-7 rounded-full flex items-center justify-center text-[var(--td-text-secondary)] hover:td-surface-hover hover:text-[var(--td-text-primary)] cursor-pointer"
        >
          <Settings size={14} />
        </button>

        <button
          type="button"
          data-testid="dock-minimize-pill"
          title="收起底部控制岛"
          aria-label="收起底部控制岛"
          onClick={() => {
            setMoreOpen(false);
            setMinimized(true);
          }}
          className="w-6 h-7 rounded-full flex items-center justify-center text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)] cursor-pointer"
        >
          <ChevronDown size={13} />
        </button>
      </div>
    </div>
  );
}
