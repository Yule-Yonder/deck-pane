// 快捷命令台横向胶囊带：与全局雪镜玻璃一致的高反差横向胶囊 + 「更多」原地展开完整命令管理浮层
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Command, Loader2, Play, Terminal } from "lucide-react";
import { ModalPortal } from "./ModalPortal";

export interface CompactQuickCommandItem {
  id: string;
  label: string;
  command: string;
  shellBadge?: string;
}

interface CompactCommandsStripProps {
  commands: CompactQuickCommandItem[];
  runningId: string | null;
  lastResult: { id: string; exitCode: number } | null;
  onRunItem: (item: CompactQuickCommandItem, silent: boolean) => void;
  renderFullPanel: () => ReactNode;
}

export function CompactCommandsStrip({
  commands,
  runningId,
  lastResult,
  onRunItem,
  renderFullPanel,
}: CompactCommandsStripProps) {
  const [managerOpen, setManagerOpen] = useState(false);
  const [pendingConfirm, setPendingConfirm] = useState<CompactQuickCommandItem | null>(null);

  useEffect(() => {
    if (!managerOpen && !pendingConfirm) return;
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        setPendingConfirm(null);
        setManagerOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [managerOpen, pendingConfirm]);

  const topCommands = commands.slice(0, 2);

  return (
    <div className="w-full h-full flex items-center justify-center">
      <div
        data-testid="commands-compact-strip"
        data-hit-region="shaped-card"
        className="w-full h-[52px] max-h-[56px] rounded-full flex items-center justify-between gap-2 px-3 select-none cursor-grab active:cursor-grabbing"
        style={{
          background: "var(--td-card-bg, rgba(246, 250, 255, 0.84))",
          border: "1px solid var(--td-card-border, rgba(255, 255, 255, 0.92))",
          boxShadow: "var(--td-card-shadow, 0 14px 34px rgba(15, 32, 58, 0.14))",
          color: "var(--td-text-primary, #0f172a)",
        }}
      >
        <span
          className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[var(--td-accent)]"
          style={{ backgroundColor: "rgb(var(--td-accent-rgb, 2 132 199) / 0.14)" }}
          title="拖拽移动命令胶囊带"
        >
          <Command size={13} />
        </span>

        <div className="flex items-center gap-1.5 min-w-0 flex-1 overflow-hidden">
          {topCommands.length === 0 ? (
            <span className="text-[0.6875rem] text-[var(--td-text-muted)] truncate px-1">
              暂无命令，点右侧管理添加
            </span>
          ) : (
            topCommands.map((item, idx) => {
              const busy = runningId === item.id;
              const finished = lastResult?.id === item.id;
              const ok = lastResult?.exitCode === 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`commands-compact-run-${item.id}`}
                  title={`选择运行方式：${item.command}`}
                  disabled={busy}
                  onClick={(e) => {
                    e.stopPropagation();
                    setPendingConfirm(item);
                  }}
                  style={
                    idx === 0
                      ? undefined
                      : { backgroundColor: "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)" }
                  }
                  className={`px-2.5 py-1 rounded-full text-[0.6875rem] font-semibold inline-flex items-center gap-1 truncate min-w-0 max-w-[144px] justify-center transition-[background-color,border-color,color,transform] duration-150 cursor-pointer ${
                    idx === 0
                      ? "bg-[var(--td-accent)] text-[var(--td-on-accent)] shadow-sm hover:brightness-110"
                      : "text-[var(--td-text-primary)] hover:opacity-90"
                  }`}
                >
                  {busy ? (
                    <Loader2 size={10} className="animate-spin shrink-0" />
                  ) : (
                    <Play size={10} className="shrink-0" />
                  )}
                  <span className="truncate">{item.label}</span>
                  {!busy && finished && (
                    <span
                      className={`text-[0.625rem] font-bold shrink-0 ${
                        ok
                          ? idx === 0
                            ? "text-[var(--td-on-accent)]"
                            : "text-[var(--td-success)]"
                          : "text-[var(--td-danger)]"
                      }`}
                    >
                      {ok ? "✓" : "!"}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>

        <button
          type="button"
          data-testid="commands-compact-more"
          onClick={(e) => {
            e.stopPropagation();
            setManagerOpen(true);
          }}
          style={{ backgroundColor: "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)" }}
          className="px-3 py-1 rounded-full text-[0.6875rem] font-medium text-[var(--td-text-secondary)] hover:text-[var(--td-text-primary)] shrink-0 transition-colors cursor-pointer"
          title="打开完整命令管理与输出日志"
        >
          更多
        </button>
      </div>

      {pendingConfirm && (
        <ModalPortal>
          <div
            data-testid="commands-compact-confirm"
            data-hit-region="modal"
            onClick={() => setPendingConfirm(null)}
            className="fixed inset-0 z-[80] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-sm rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-7 h-7 rounded-xl text-[var(--td-accent)] flex items-center justify-center shrink-0"
                    style={{ backgroundColor: "rgb(var(--td-accent-rgb, 2 132 199) / 0.14)" }}
                  >
                    <Terminal size={14} />
                  </span>
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-sm font-semibold truncate">{pendingConfirm.label}</span>
                      {pendingConfirm.shellBadge && (
                        <span className="px-1.5 py-0.5 rounded border td-border-soft text-[0.625rem] text-[var(--td-text-muted)] shrink-0">
                          {pendingConfirm.shellBadge}
                        </span>
                      )}
                    </div>
                    <div className="text-[0.6875rem] text-[var(--td-text-muted)]">
                      选择运行方式
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  aria-label="关闭确认框"
                  onClick={() => setPendingConfirm(null)}
                  className="w-6 h-6 rounded-lg hover:td-surface-hover flex items-center justify-center text-sm shrink-0"
                >
                  ×
                </button>
              </div>

              <div className="px-2.5 py-2 rounded-xl border td-border-soft td-surface-item font-mono text-[0.6875rem] text-[var(--td-text-primary)] break-all">
                {pendingConfirm.command}
              </div>

              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] leading-relaxed">
                交互式命令（如登录、确认输入）建议「终端运行」；仅需后台捕获末尾输出时可选「静默运行」。
              </p>

              <div className="flex items-center justify-end gap-2 pt-0.5">
                <button
                  type="button"
                  data-testid="commands-confirm-cancel"
                  onClick={() => setPendingConfirm(null)}
                  className="px-3 py-1.5 rounded-xl border td-border-soft td-surface-item text-[0.6875rem] text-[var(--td-text-secondary)] hover:text-[var(--td-text-primary)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="commands-confirm-silent"
                  onClick={() => {
                    const target = pendingConfirm;
                    setPendingConfirm(null);
                    onRunItem(target, true);
                  }}
                  className="px-3 py-1.5 rounded-xl border td-border-soft td-surface-item text-[0.6875rem] font-medium text-[var(--td-text-primary)] hover:td-surface-hover cursor-pointer"
                >
                  静默运行
                </button>
                <button
                  type="button"
                  data-testid="commands-confirm-terminal"
                  onClick={() => {
                    const target = pendingConfirm;
                    setPendingConfirm(null);
                    onRunItem(target, false);
                  }}
                  className="px-3.5 py-1.5 rounded-xl bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[0.6875rem] font-semibold shadow-sm hover:brightness-110 active:scale-[0.98] transition cursor-pointer"
                >
                  终端运行（默认）
                </button>
              </div>
            </div>
          </div>
        </ModalPortal>
      )}

      {managerOpen && (
        <ModalPortal>
          <div
            data-testid="commands-compact-popover"
            data-hit-region="modal"
            onClick={() => setManagerOpen(false)}
            className="fixed inset-0 z-[75] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md h-[420px] flex flex-col rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 gap-2.5 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between shrink-0">
                <div className="flex items-center gap-2">
                  <span
                    className="w-6 h-6 rounded-lg text-[var(--td-accent)] flex items-center justify-center"
                    style={{ backgroundColor: "rgba(56, 189, 248, 0.16)" }}
                  >
                    <Terminal size={14} />
                  </span>
                  <h3 className="text-sm font-semibold">快捷命令台 · 全部与输出</h3>
                </div>
                <button
                  type="button"
                  aria-label="关闭"
                  onClick={() => setManagerOpen(false)}
                  className="w-6 h-6 rounded-lg hover:td-surface-hover flex items-center justify-center text-sm"
                >
                  ×
                </button>
              </div>
              <div className="flex-1 min-h-0">{renderFullPanel()}</div>
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
