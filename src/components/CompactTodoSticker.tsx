// Todo 待办卡桌面轻量贴纸视图：适配 168×148 并排时钟位与窄列模式，默认收起大月历，点「月历」按需弹出完整界面
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { CalendarDays, CheckSquare } from "lucide-react";
import type { TodoEntry } from "../shared/types";
import { ModalPortal } from "./ModalPortal";

interface CompactTodoStickerProps {
  activeTodos: TodoEntry[];
  pendingCount: number;
  draftText: string;
  onDraftTextChange: (next: string) => void;
  onQuickAdd: () => void;
  onToggleTodo: (todo: TodoEntry) => void;
  renderExpandedPanel: (initialTab: "once" | "calendar") => ReactNode;
}

export function CompactTodoSticker({
  activeTodos,
  pendingCount,
  draftText,
  onDraftTextChange,
  onQuickAdd,
  onToggleTodo,
  renderExpandedPanel,
}: CompactTodoStickerProps) {
  const [expandedTab, setExpandedTab] = useState<"once" | "calendar" | null>(null);

  useEffect(() => {
    if (!expandedTab) return;
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        setExpandedTab(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [expandedTab]);

  const topItems = activeTodos.slice(0, 2);
  const restCount = Math.max(0, activeTodos.length - topItems.length);

  return (
    <>
      <div
        data-testid="todo-compact-sticker"
        className="h-full flex flex-col gap-1.5 min-h-0"
      >
        <div className="flex items-center justify-between gap-1 shrink-0">
          <span className="px-1.5 py-0.5 rounded-full bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[0.625rem] font-semibold tabular-nums whitespace-nowrap">
            {pendingCount} 待办
          </span>
          <button
            type="button"
            data-testid="todo-compact-calendar-btn"
            onClick={(e) => {
              e.stopPropagation();
              setExpandedTab("calendar");
            }}
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[0.625rem] font-medium td-surface-item border td-border-soft text-[var(--td-accent)] hover:td-surface-hover cursor-pointer whitespace-nowrap"
            title="展开月历与全部待办"
          >
            <CalendarDays size={10} />
            展开月历
          </button>
        </div>

        <input
          type="text"
          value={draftText}
          onChange={(e) => onDraftTextChange(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") onQuickAdd();
          }}
          placeholder="+ Enter 快添..."
          className="w-full shrink-0 px-2 py-0.5 rounded-lg border td-border-soft td-surface-item text-[0.625rem] text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:border-[var(--td-accent)]"
        />

        <div className="flex-1 min-h-0 space-y-1 overflow-y-auto pr-0.5">
          {topItems.length === 0 ? (
            <div className="py-1 text-center text-[0.625rem] text-[var(--td-text-muted)]">
              暂无待办
            </div>
          ) : (
            topItems.map((todo) => (
              <div
                key={todo.id}
                className="flex items-center gap-1.5 px-2 py-0.5 rounded-lg td-surface-item border td-border-subtle"
              >
                <button
                  type="button"
                  aria-label={`完成 ${todo.text}`}
                  onClick={() => onToggleTodo(todo)}
                  className="w-3 h-3 rounded-full border border-[var(--td-accent)] shrink-0 hover:opacity-80"
                />
                <span className="flex-1 truncate text-[0.6875rem] text-[var(--td-text-primary)]">
                  {todo.text}
                </span>
              </div>
            ))
          )}
          {restCount > 0 && (
            <button
              type="button"
              onClick={() => setExpandedTab("once")}
              className="w-full text-center text-[0.625rem] text-[var(--td-accent)] hover:underline"
            >
              +{restCount} 项 ▸
            </button>
          )}
        </div>
      </div>

      {expandedTab && (
        <ModalPortal>
          <div
            data-testid="todo-compact-popover"
            data-hit-region="modal"
            onClick={() => setExpandedTab(null)}
            className="fixed inset-0 z-[75] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md h-[480px] flex flex-col rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 gap-2.5 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <span
                    className="w-6 h-6 rounded-lg text-[var(--td-accent)] flex items-center justify-center"
                    style={{ backgroundColor: "rgba(56, 189, 248, 0.16)" }}
                  >
                    <CheckSquare size={14} />
                  </span>
                  <h3 className="text-sm font-semibold">待办清单与月历视图</h3>
                </div>
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setExpandedTab(null)}
                  className="w-6 h-6 rounded-lg hover:td-surface-hover flex items-center justify-center text-sm"
                >
                  ×
                </button>
              </div>
              <div className="flex-1 min-h-0">{renderExpandedPanel(expandedTab)}</div>
            </div>
          </div>
        </ModalPortal>
      )}
    </>
  );
}
