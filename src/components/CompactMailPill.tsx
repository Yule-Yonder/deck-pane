// 邮箱聚合卡紧凑胶囊贴纸视图：与全局雪镜玻璃材质一致的横向胶囊条 + 原地弹出快速收件箱浮层
import { useEffect, useState } from "react";
import { Lock, Mail, PenSquare, RefreshCw, Settings, Sparkles } from "lucide-react";
import type { MailAccountSummary, MailMessageHeader } from "../shared/ipc";
import { ModalPortal } from "./ModalPortal";

interface CompactMailPillProps {
  totalUnread: number;
  messages: MailMessageHeader[];
  accountsById: Record<string, MailAccountSummary>;
  privacyLocked: boolean;
  syncing: boolean;
  onUnlock: () => void;
  onCompose: () => void;
  onRefresh: () => void;
  onSelectMessage: (msg: MailMessageHeader) => void;
  onOpenSettings: () => void;
}

export function CompactMailPill({
  totalUnread,
  messages,
  accountsById,
  privacyLocked,
  syncing,
  onUnlock,
  onCompose,
  onRefresh,
  onSelectMessage,
  onOpenSettings,
}: CompactMailPillProps) {
  const [popoverOpen, setPopoverOpen] = useState(false);

  useEffect(() => {
    if (!popoverOpen) return;
    const onKeyDown = (evt: KeyboardEvent) => {
      if (evt.key === "Escape") {
        setPopoverOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [popoverOpen]);

  const previewMessages = messages.slice(0, 6);

  return (
    <div className="w-full h-full flex items-center justify-center">
      <div
        data-testid="mail-compact-pill"
        data-hit-region="shaped-card"
        className="w-full h-[52px] max-h-[56px] rounded-full flex items-center gap-2 px-3.5 select-none cursor-grab active:cursor-grabbing"
        style={{
          background: "var(--td-card-bg, rgba(246, 250, 255, 0.84))",
          border: "1px solid var(--td-card-border, rgba(255, 255, 255, 0.92))",
          boxShadow: "var(--td-card-shadow, 0 14px 34px rgba(15, 32, 58, 0.14))",
          color: "var(--td-text-primary, #0f172a)",
        }}
      >
        <button
          type="button"
          data-testid="mail-compact-toggle"
          onClick={(e) => {
            e.stopPropagation();
            if (privacyLocked) {
              onUnlock();
              return;
            }
            setPopoverOpen((prev) => !prev);
          }}
          className="inline-flex items-center gap-2 min-w-0 max-w-[68%] shrink-0 text-left cursor-pointer rounded-full pr-1.5 py-0.5 hover:td-surface-hover transition-colors"
          title={privacyLocked ? "点击解锁邮箱" : "点击展开近期邮件"}
        >
          <span
            className="w-7 h-7 rounded-full flex items-center justify-center shrink-0 text-[var(--td-accent)]"
            style={{ backgroundColor: "rgb(var(--td-accent-rgb, 2 132 199) / 0.14)" }}
          >
            {privacyLocked ? <Lock size={13} /> : <Mail size={13} />}
          </span>
          <span className="text-xs font-semibold truncate text-[var(--td-text-primary)]">
            邮箱聚合
          </span>
          {privacyLocked ? (
            <span
              className="px-2 py-0.5 rounded-full text-[0.625rem] font-semibold text-amber-700 shrink-0"
              style={{ backgroundColor: "rgba(245, 158, 11, 0.18)" }}
            >
              已锁定
            </span>
          ) : (
            <span
              data-testid="mail-compact-unread"
              className="px-2 py-0.5 rounded-full text-[0.625rem] font-bold tabular-nums shrink-0"
              style={{
                backgroundColor:
                  totalUnread > 0 ? "var(--td-accent)" : "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)",
                color: totalUnread > 0 ? "var(--td-on-accent)" : "var(--td-text-secondary)",
              }}
            >
              {totalUnread > 0 ? `${totalUnread} 未读` : "已读清"}
            </span>
          )}
        </button>

        {/* 中段留白区域显式承载胶囊拖拽手柄，避免被左侧按钮 flex-1 吞掉全部鼠标按下事件 */}
        <div
          data-testid="mail-compact-drag-spacer"
          title="按住空白处拖拽移动胶囊"
          className="flex-1 h-full min-w-[24px] cursor-grab active:cursor-grabbing"
        />

        {!privacyLocked && (
          <button
            type="button"
            data-testid="mail-compact-compose"
            onClick={(e) => {
              e.stopPropagation();
              onCompose();
            }}
            className="px-3 py-1 rounded-full text-[0.6875rem] font-medium text-[var(--td-text-primary)] inline-flex items-center gap-1 shrink-0 transition-opacity hover:opacity-90 cursor-pointer"
            style={{ backgroundColor: "rgb(var(--td-scrim-rgb, 15 23 42) / 0.08)" }}
            title="写新邮件"
          >
            <PenSquare size={11} />
            写邮件
          </button>
        )}
      </div>

      {popoverOpen && !privacyLocked && (
        <ModalPortal>
          <div
            data-testid="mail-compact-popover"
            data-hit-region="modal"
            onClick={() => setPopoverOpen(false)}
            className="fixed inset-0 z-[75] flex items-center justify-center td-backdrop p-4"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-md rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className="w-6 h-6 rounded-lg text-[var(--td-accent)] flex items-center justify-center"
                    style={{ backgroundColor: "rgba(56, 189, 248, 0.16)" }}
                  >
                    <Mail size={14} />
                  </span>
                  <div>
                    <h3 className="text-sm font-semibold">近期邮件快速预览</h3>
                    <p className="text-[0.625rem] text-[var(--td-text-muted)]">
                      共 {totalUnread} 封未读，点击条目可查看正文、回复或转发
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="刷新邮件"
                    onClick={onRefresh}
                    className="w-7 h-7 rounded-lg hover:td-surface-hover flex items-center justify-center"
                  >
                    <RefreshCw size={13} className={syncing ? "animate-spin" : ""} />
                  </button>
                  <button
                    type="button"
                    title="写邮件"
                    onClick={() => {
                      setPopoverOpen(false);
                      onCompose();
                    }}
                    className="px-2 py-1 rounded-lg bg-[var(--td-accent)] text-[var(--td-on-accent)] text-[0.6875rem] font-medium inline-flex items-center gap-1"
                  >
                    <PenSquare size={11} />
                    写信
                  </button>
                  <button
                    type="button"
                    title="账户与签名设置"
                    onClick={() => {
                      setPopoverOpen(false);
                      onOpenSettings();
                    }}
                    className="w-7 h-7 rounded-lg hover:td-surface-hover flex items-center justify-center"
                  >
                    <Settings size={13} />
                  </button>
                  <button
                    type="button"
                    aria-label="关闭"
                    onClick={() => setPopoverOpen(false)}
                    className="w-7 h-7 rounded-lg hover:td-surface-hover flex items-center justify-center text-sm"
                  >
                    ×
                  </button>
                </div>
              </div>

              {previewMessages.length === 0 ? (
                <div className="py-8 text-center text-[0.6875rem] text-[var(--td-text-muted)] space-y-1">
                  <Sparkles size={18} className="mx-auto opacity-60" />
                  <div>当前暂无近期邮件或尚未配置账户</div>
                </div>
              ) : (
                <div className="space-y-1.5 max-h-[55vh] overflow-y-auto pr-0.5">
                  {previewMessages.map((msg) => {
                    const account = accountsById[msg.accountId];
                    return (
                      <button
                        key={`${msg.accountId}:${msg.uid}`}
                        type="button"
                        onClick={() => {
                          setPopoverOpen(false);
                          onSelectMessage(msg);
                        }}
                        className="w-full text-left px-3 py-2 rounded-xl border td-border-soft td-surface-item hover:td-surface-hover transition-colors flex items-start gap-2"
                      >
                        <span
                          aria-hidden="true"
                          className="w-2 h-2 rounded-full mt-1.5 shrink-0"
                          style={{
                            backgroundColor: msg.seen
                              ? "transparent"
                              : (account?.colorHex ?? "var(--td-accent)"),
                          }}
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center justify-between gap-2">
                            <span
                              className={`text-xs truncate ${
                                msg.seen ? "font-normal text-[var(--td-text-secondary)]" : "font-semibold"
                              }`}
                            >
                              {msg.subject || "(无主题)"}
                            </span>
                            <span className="text-[0.625rem] text-[var(--td-text-muted)] shrink-0">
                              {msg.dateDisplay}
                            </span>
                          </div>
                          <div className="text-[0.625rem] text-[var(--td-text-muted)] truncate mt-0.5">
                            {msg.sender}
                            {account?.label ? ` · ${account.label}` : ""}
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </ModalPortal>
      )}
    </div>
  );
}
