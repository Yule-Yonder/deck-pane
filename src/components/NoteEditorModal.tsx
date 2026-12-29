// 随笔 Markdown 三模编辑弹窗（编辑 / 分栏 / 预览 + 全屏 + 自动保存 + 全主题令牌适配）
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Maximize2, Shrink } from "lucide-react";
import { AiMarkdown } from "./AiMarkdown";
import { ModalPortal } from "./ModalPortal";
import { NoteSlashMenu } from "./NoteSlashMenu";
import {
  applyToolbarAction,
  computeSmartEnter,
  computeSmartTab,
  detectSlashTrigger,
  filterSlashTemplates,
  replaceTextRange,
  resolveSlashTemplateText,
  SYNTAX_CHEAT_ITEMS,
  toggleMarkdownTaskByIndex,
} from "../shared/noteMarkdownHelpers";
import type { SlashTemplate } from "../shared/noteMarkdownHelpers";

export interface EditingNoteDraft {
  id: string;
  title: string;
  tagsText: string;
  body: string;
  isNew?: boolean;
}

export type EditorMode = "edit" | "split" | "preview";

type SaveStatus = "idle" | "pending" | "saving" | "saved" | "error";

const AUTO_SAVE_DELAY_MS = 700;

interface Props {
  initial: EditingNoteDraft;
  initialMode?: EditorMode;
  initialFullscreen?: boolean;
  isPinned: boolean;
  errorMsg: string | null;
  onClose: () => void;
  onSave: (draft: EditingNoteDraft, closeAfterSave: boolean) => Promise<boolean>;
  onDelete: (id: string) => void;
  onPin: (draft: EditingNoteDraft) => Promise<void>;
}

const TOOLBAR_BUTTONS: Array<{ id: string; label: string; title: string }> = [
  { id: "h2", label: "H2", title: "二级标题" },
  { id: "bold", label: "B", title: "加粗（Ctrl+B）" },
  { id: "italic", label: "I", title: "斜体（Ctrl+I）" },
  { id: "code-inline", label: "`c`", title: "行内代码（Ctrl+`）" },
  { id: "bullet", label: "• 列表", title: "无序列表" },
  { id: "task", label: "☑ 任务", title: "任务清单" },
  { id: "quote", label: "引用", title: "引用块" },
  { id: "code", label: "代码块", title: "围栏代码块" },
  { id: "table", label: "表格", title: "插入表格" },
  { id: "link", label: "链接", title: "插入链接（Ctrl+K）" },
  { id: "date", label: "日期", title: "插入今日日期" },
];

function isSameContent(a: EditingNoteDraft, b: EditingNoteDraft): boolean {
  return (
    a.title === b.title &&
    a.tagsText === b.tagsText &&
    a.body === b.body
  );
}

function hasAnyContent(draft: EditingNoteDraft): boolean {
  return Boolean(
    draft.title.trim() || draft.tagsText.trim() || draft.body.trim(),
  );
}

function formatSavedTime(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

/** 三模 Markdown 随笔编辑弹窗（基于 --td-* 语义令牌适配所有内置与插件主题） */
export function NoteEditorModal({
  initial,
  initialMode = "split",
  initialFullscreen = false,
  isPinned,
  errorMsg,
  onClose,
  onSave,
  onDelete,
  onPin,
}: Props) {
  const [mode, setMode] = useState<EditorMode>(initialMode);
  const [isFullscreen, setIsFullscreen] = useState(initialFullscreen);
  const [draft, setDraft] = useState<EditingNoteDraft>(initial);
  /** 本次打开弹窗时的初始快照（用于「还原」按钮） */
  const [initialSnapshot] = useState<EditingNoteDraft>(initial);
  /** 最近一次已成功落盘的快照 */
  const [persistedSnapshot, setPersistedSnapshot] =
    useState<EditingNoteDraft>(initial);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>("idle");
  const [savedAt, setSavedAt] = useState<string>("");
  const [showCheat, setShowCheat] = useState(false);
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashState, setSlashState] = useState<{
    start: number;
    end: number;
    query: string;
  } | null>(null);

  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const draftRef = useRef<EditingNoteDraft>(initial);
  const persistedRef = useRef<EditingNoteDraft>(initial);
  const autoSaveTimerRef = useRef<number | null>(null);
  const inFlightRef = useRef<Promise<boolean> | null>(null);
  const mountedRef = useRef(true);

  draftRef.current = draft;

  const isDirty = useMemo(
    () => !isSameContent(draft, persistedSnapshot),
    [draft, persistedSnapshot],
  );
  const canRestore = useMemo(
    () => !isSameContent(draft, initialSnapshot),
    [draft, initialSnapshot],
  );
  const slashItems = useMemo(
    () => (slashState ? filterSlashTemplates(slashState.query) : []),
    [slashState],
  );

  useEffect(() => {
    setSlashIndex(0);
  }, [slashState?.query]);

  const clearAutoSaveTimer = useCallback(() => {
    if (autoSaveTimerRef.current !== null) {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearAutoSaveTimer();
    };
  }, [clearAutoSaveTimer]);

  /** 串行化落盘：避免快速输入时乱序覆盖，空新建随笔自动跳过 */
  const persistNow = useCallback(
    async (
      targetDraft: EditingNoteDraft,
      closeAfterSave: boolean,
    ): Promise<boolean> => {
      clearAutoSaveTimer();
      // 新建随笔且尚未写入任何内容时不落盘，避免产生空白垃圾文件
      if (targetDraft.isNew && !hasAnyContent(targetDraft)) {
        if (closeAfterSave) {
          onClose();
        }
        return true;
      }

      if (isSameContent(targetDraft, persistedRef.current)) {
        if (closeAfterSave) {
          onClose();
        }
        return true;
      }

      if (inFlightRef.current) {
        await inFlightRef.current;
        if (isSameContent(draftRef.current, persistedRef.current)) {
          if (closeAfterSave) {
            onClose();
          }
          return true;
        }
      }

      const snapshotToSave = closeAfterSave ? draftRef.current : targetDraft;
      if (mountedRef.current) {
        setSaveStatus("saving");
      }

      const task = (async () => {
        try {
          const ok = await onSave(snapshotToSave, closeAfterSave);
          if (ok) {
            const committed: EditingNoteDraft = {
              ...snapshotToSave,
              isNew: false,
            };
            persistedRef.current = committed;
            if (mountedRef.current && !closeAfterSave) {
              setPersistedSnapshot(committed);
              setDraft((prev) =>
                prev.isNew ? { ...prev, isNew: false } : prev,
              );
              setSavedAt(formatSavedTime());
              setSaveStatus(
                isSameContent(draftRef.current, committed)
                  ? "saved"
                  : "pending",
              );
            }
          } else if (mountedRef.current) {
            setSaveStatus("error");
          }
          return ok;
        } catch {
          if (mountedRef.current) {
            setSaveStatus("error");
          }
          return false;
        } finally {
          inFlightRef.current = null;
        }
      })();

      inFlightRef.current = task;
      return task;
    },
    [clearAutoSaveTimer, onClose, onSave],
  );

  /** 内容变更后防抖自动保存（700ms） */
  useEffect(() => {
    if (isSameContent(draft, persistedRef.current)) {
      return;
    }
    if (draft.isNew && !hasAnyContent(draft)) {
      setSaveStatus("idle");
      clearAutoSaveTimer();
      return;
    }
    setSaveStatus((prev) => (prev === "saving" ? prev : "pending"));
    clearAutoSaveTimer();
    autoSaveTimerRef.current = window.setTimeout(() => {
      autoSaveTimerRef.current = null;
      void persistNow(draftRef.current, false);
    }, AUTO_SAVE_DELAY_MS);
    return clearAutoSaveTimer;
  }, [clearAutoSaveTimer, draft, persistNow]);

  const flushAndClose = useCallback(async () => {
    if (slashState) {
      setSlashState(null);
      return;
    }
    if (showCheat) {
      setShowCheat(false);
      return;
    }
    clearAutoSaveTimer();
    const current = draftRef.current;
    if (current.isNew && !hasAnyContent(current)) {
      onClose();
      return;
    }
    if (!isSameContent(current, persistedRef.current) || inFlightRef.current) {
      const ok = await persistNow(current, true);
      if (!ok) {
        return;
      }
      return;
    }
    onClose();
  }, [clearAutoSaveTimer, onClose, persistNow, showCheat, slashState]);

  const applyEditResult = useCallback(
    (result: { value: string; selectionStart: number; selectionEnd: number }) => {
      setDraft((prev) => ({ ...prev, body: result.value }));
      window.requestAnimationFrame(() => {
        const el = textareaRef.current;
        if (el) {
          el.focus();
          el.setSelectionRange(result.selectionStart, result.selectionEnd);
        }
      });
    },
    [],
  );

  const runToolbarAction = useCallback(
    async (actionId: string) => {
      const el = textareaRef.current;
      const start = el?.selectionStart ?? draft.body.length;
      const end = el?.selectionEnd ?? draft.body.length;
      let clipboardUrl: string | undefined;
      if (actionId === "link" && navigator.clipboard?.readText) {
        try {
          const clip = await navigator.clipboard.readText();
          if (/^https?:\/\/\S+$/i.test(clip.trim())) {
            clipboardUrl = clip.trim();
          }
        } catch {
          // 剪贴板读取受限时静默使用占位地址
        }
      }
      const next = applyToolbarAction(
        draft.body,
        start,
        end,
        actionId,
        clipboardUrl,
      );
      setSlashState(null);
      setShowCheat(false);
      if (mode === "preview") {
        setMode("edit");
      }
      applyEditResult(next);
    },
    [applyEditResult, draft.body, mode],
  );

  const insertSlashTemplate = useCallback(
    (template: SlashTemplate) => {
      if (!slashState) {
        return;
      }
      const text = resolveSlashTemplateText(template);
      const next = replaceTextRange(
        draft.body,
        slashState.start,
        slashState.end,
        text,
        template.cursorOffset,
        template.selectLength,
      );
      setSlashState(null);
      applyEditResult(next);
    },
    [applyEditResult, draft.body, slashState],
  );

  const handleRestoreInitial = useCallback(() => {
    clearAutoSaveTimer();
    setDraft((prev) => ({
      ...initialSnapshot,
      isNew: prev.isNew && persistedRef.current.isNew,
    }));
  }, [clearAutoSaveTimer, initialSnapshot]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void persistNow(draftRef.current, false);
        return;
      }
      if (mod && e.key === "Enter") {
        e.preventDefault();
        void flushAndClose();
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        void flushAndClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [flushAndClose, persistNow]);

  const handleTextareaChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    const nextValue = e.target.value;
    const cursor = e.target.selectionStart ?? nextValue.length;
    setDraft((prev) => ({ ...prev, body: nextValue }));
    setSlashState(detectSlashTrigger(nextValue, cursor));
  };

  const handleTextareaKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (slashState && slashItems.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setSlashIndex((prev) => (prev + 1) % slashItems.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setSlashIndex(
          (prev) => (prev - 1 + slashItems.length) % slashItems.length,
        );
        return;
      }
      if (e.key === "Enter" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        insertSlashTemplate(slashItems[slashIndex] ?? slashItems[0]);
        return;
      }
    }

    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === "b") {
      e.preventDefault();
      void runToolbarAction("bold");
      return;
    }
    if (mod && e.key.toLowerCase() === "i") {
      e.preventDefault();
      void runToolbarAction("italic");
      return;
    }
    if (mod && e.key.toLowerCase() === "k") {
      e.preventDefault();
      void runToolbarAction("link");
      return;
    }
    if (mod && e.key === "`") {
      e.preventDefault();
      void runToolbarAction("code-inline");
      return;
    }

    const el = e.currentTarget;
    if (e.key === "Tab") {
      e.preventDefault();
      const next = computeSmartTab(
        draft.body,
        el.selectionStart,
        el.selectionEnd,
        e.shiftKey,
      );
      applyEditResult(next);
      return;
    }

    if (e.key === "Enter" && !e.shiftKey && !mod) {
      const next = computeSmartEnter(
        draft.body,
        el.selectionStart,
        el.selectionEnd,
      );
      if (next) {
        e.preventDefault();
        setSlashState(null);
        applyEditResult(next);
      }
    }
  };

  const statusBadge = (() => {
    if (saveStatus === "saving") {
      return {
        text: "保存中…",
        style: {
          background: "var(--td-item-bg)",
          color: "var(--td-text-secondary)",
        },
      };
    }
    if (saveStatus === "error") {
      return {
        text: "保存失败",
        style: {
          background: "rgba(var(--td-danger-rgb) / 0.14)",
          color: "var(--td-danger)",
        },
      };
    }
    if (saveStatus === "pending" || isDirty) {
      return {
        text: "待自动保存",
        style: {
          background: "rgba(var(--td-accent-rgb) / 0.14)",
          color: "var(--td-warning)",
        },
      };
    }
    if (saveStatus === "saved") {
      return {
        text: savedAt ? `已自动保存 ${savedAt}` : "已自动保存",
        style: {
          background: "rgba(var(--td-accent-rgb) / 0.12)",
          color: "var(--td-success)",
        },
      };
    }
    return null;
  })();

  return (
    <ModalPortal>
      <div
        data-hit-region="modal"
        onClick={() => void flushAndClose()}
        className={`fixed inset-0 z-50 flex items-center justify-center td-backdrop ${
          isFullscreen ? "p-2 sm:p-3" : "p-4"
        }`}
      >
        <div
          role="dialog"
          aria-modal="true"
          onClick={(e) => e.stopPropagation()}
          className={`flex flex-col rounded-2xl border td-border-soft td-modal-surface shadow-2xl overflow-hidden text-xs text-[var(--td-text-primary)] ${
            isFullscreen
              ? "w-[96vw] h-[94vh] max-w-none max-h-none"
              : "w-full max-w-4xl max-h-[88vh]"
          }`}
        >
          {/* 弹窗标题、自动保存状态与模式切换 */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 border-b td-border-subtle td-surface-item shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              <h3 className="text-sm font-semibold truncate">
                {draft.isNew ? "新建 Markdown 随笔" : "编辑 Markdown 随笔"}
              </h3>
              {statusBadge && (
                <span
                  data-testid="note-save-status"
                  className="px-1.5 py-0.5 rounded text-[11px] font-medium whitespace-nowrap"
                  style={statusBadge.style}
                >
                  {statusBadge.text}
                </span>
              )}
              {saveStatus === "error" && (
                <button
                  type="button"
                  onClick={() => void persistNow(draftRef.current, false)}
                  className="cursor-pointer text-[11px] underline"
                  style={{ color: "var(--td-accent)" }}
                >
                  重试
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <div className="flex items-center gap-0.5 p-0.5 rounded-lg border td-border-soft td-surface">
                {(
                  [
                    { id: "edit", label: "编辑" },
                    { id: "split", label: "分栏" },
                    { id: "preview", label: "预览" },
                  ] as const
                ).map((item) => {
                  const active = mode === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setMode(item.id)}
                      className="cursor-pointer px-2.5 py-1 rounded-md text-xs font-medium transition"
                      style={
                        active
                          ? {
                              background: "var(--td-accent)",
                              color: "var(--td-on-accent)",
                            }
                          : {
                              color: "var(--td-text-muted)",
                            }
                      }
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
              <button
                type="button"
                data-testid="note-toggle-fullscreen-btn"
                title={isFullscreen ? "退出全屏" : "全屏展开"}
                aria-label={isFullscreen ? "退出全屏" : "全屏展开"}
                onClick={() => setIsFullscreen((prev) => !prev)}
                className="w-7 h-7 cursor-pointer rounded-lg inline-flex items-center justify-center hover:td-surface-hover text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)]"
              >
                {isFullscreen ? (
                  <Shrink className="h-3.5 w-3.5" />
                ) : (
                  <Maximize2 className="h-3.5 w-3.5" />
                )}
              </button>
              <button
                type="button"
                aria-label="关闭编辑弹窗"
                onClick={() => void flushAndClose()}
                className="w-7 h-7 cursor-pointer rounded-lg hover:td-surface-hover text-sm"
              >
                ×
              </button>
            </div>
          </div>

          {errorMsg && (
            <div
              className="mx-4 mt-2 px-2.5 py-1.5 rounded-lg text-[11px] shrink-0 border"
              style={{
                background: "rgba(var(--td-danger-rgb) / 0.12)",
                borderColor: "rgba(var(--td-danger-rgb) / 0.35)",
                color: "var(--td-danger)",
              }}
            >
              {errorMsg}
            </div>
          )}

          {/* 标题与标签 */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 px-4 pt-3 shrink-0">
            <input
              type="text"
              value={draft.title}
              onChange={(e) => setDraft({ ...draft, title: e.target.value })}
              placeholder="随笔标题"
              className="sm:col-span-2 rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] font-medium outline-none focus:ring-1 focus:ring-[var(--td-accent)]"
            />
            <input
              type="text"
              value={draft.tagsText}
              onChange={(e) => setDraft({ ...draft, tagsText: e.target.value })}
              placeholder="标签（逗号分隔，例如：运维, 备忘）"
              className="rounded-lg px-2.5 py-1.5 border td-border-soft td-input-surface text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] outline-none focus:ring-1 focus:ring-[var(--td-accent)]"
            />
          </div>

          {/* 工具栏 */}
          <div className="relative flex items-center justify-between gap-2 px-4 pt-2.5 pb-2 border-b td-border-subtle shrink-0">
            <div className="flex items-center gap-1 overflow-x-auto whitespace-nowrap">
              {TOOLBAR_BUTTONS.map((btn) => (
                <button
                  key={btn.id}
                  type="button"
                  title={btn.title}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void runToolbarAction(btn.id)}
                  className="cursor-pointer px-2 py-1 rounded-md text-[11px] td-surface-item border td-border-soft text-[var(--td-text-primary)] hover:td-surface-hover transition shrink-0"
                >
                  {btn.label}
                </button>
              ))}
            </div>
            <button
              type="button"
              title="Markdown 语法速查"
              aria-label="语法速查"
              onClick={() => setShowCheat((prev) => !prev)}
              className="w-6 h-6 cursor-pointer rounded-md text-xs font-semibold border shrink-0 transition"
              style={
                showCheat
                  ? {
                      background: "var(--td-accent)",
                      color: "var(--td-on-accent)",
                      borderColor: "transparent",
                    }
                  : {
                      background: "var(--td-item-bg)",
                      color: "var(--td-text-primary)",
                      borderColor: "var(--td-card-border)",
                    }
              }
            >
              ?
            </button>

            {showCheat && (
              <div
                data-testid="note-syntax-cheat"
                className="absolute right-4 top-full mt-1 z-30 w-64 rounded-xl border td-border-soft td-modal-surface shadow-xl p-2 space-y-1 text-[11px]"
              >
                <div className="px-1.5 pb-1 border-b td-border-subtle text-[var(--td-text-muted)]">
                  点击插入 · 输入 / 呼出块菜单
                </div>
                {SYNTAX_CHEAT_ITEMS.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => void runToolbarAction(item.templateId)}
                    className="w-full cursor-pointer flex items-center justify-between gap-2 px-1.5 py-1 rounded-lg hover:td-surface-hover text-left"
                  >
                    <span className="font-medium">{item.label}</span>
                    <span className="font-mono text-[10px] text-[var(--td-text-muted)]">
                      {item.shortcut
                        ? `${item.syntax} · ${item.shortcut}`
                        : item.syntax}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* 主编辑区 / 实时预览区 */}
          <div
            className={`relative flex-1 min-h-[280px] overflow-hidden grid ${
              mode === "split"
                ? "grid-cols-1 md:grid-cols-2 divide-y md:divide-y-0 md:divide-x td-border-subtle"
                : "grid-cols-1"
            }`}
          >
            {slashState && mode !== "preview" && (
              <NoteSlashMenu
                items={slashItems}
                activeIndex={slashIndex}
                query={slashState.query}
                onHover={setSlashIndex}
                onSelect={insertSlashTemplate}
              />
            )}

            {mode !== "preview" && (
              <div className="flex flex-col p-3 min-h-0">
                <textarea
                  ref={textareaRef}
                  value={draft.body}
                  onChange={handleTextareaChange}
                  onKeyDown={handleTextareaKeyDown}
                  placeholder="支持 Markdown 正文；输入 / 呼出快捷块，回车自动续行..."
                  className="w-full flex-1 min-h-[220px] resize-none rounded-xl p-3 border td-border-soft td-input-surface text-[var(--td-text-primary)] placeholder:text-[var(--td-text-muted)] font-mono text-xs leading-relaxed outline-none focus:ring-1 focus:ring-[var(--td-accent)]"
                />
              </div>
            )}

            {mode !== "edit" && (
              <div className="p-4 overflow-y-auto min-h-0 td-surface">
                {draft.body.trim() ? (
                  <AiMarkdown
                    content={draft.body}
                    onToggleTask={(idx, checked) => {
                      setDraft((prev) => ({
                        ...prev,
                        body: toggleMarkdownTaskByIndex(prev.body, idx, checked),
                      }));
                    }}
                  />
                ) : (
                  <div className="py-10 text-center text-xs text-[var(--td-text-muted)]">
                    预览区：开始输入 Markdown 即可实时查看效果
                  </div>
                )}
              </div>
            )}
          </div>

          {/* 底部操作栏 */}
          <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-t td-border-subtle td-surface-item shrink-0">
            <div className="flex flex-wrap items-center gap-2">
              {!draft.isNew && (
                <button
                  type="button"
                  onClick={() => onDelete(draft.id)}
                  className="cursor-pointer px-2.5 py-1.5 rounded-lg border transition"
                  style={{
                    borderColor: "rgba(var(--td-danger-rgb) / 0.4)",
                    color: "var(--td-danger)",
                  }}
                >
                  删除
                </button>
              )}
              <button
                type="button"
                onClick={() => void onPin(draft)}
                className="cursor-pointer px-2.5 py-1.5 rounded-lg border td-border-soft td-surface text-[var(--td-text-primary)] hover:td-surface-hover transition"
              >
                {isPinned ? "已钉选" : "钉选到便签"}
              </button>
              <span className="hidden sm:inline text-[11px] text-[var(--td-text-muted)]">
                自动保存 · Ctrl+S 立即保存 · Esc 保存并关闭
              </span>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRestoreInitial}
                disabled={!canRestore}
                title="还原到打开本次弹窗前的内容"
                className="cursor-pointer px-2.5 py-1.5 rounded-lg td-surface-hover text-[var(--td-text-secondary)] disabled:opacity-40 disabled:cursor-not-allowed"
              >
                还原
              </button>
              <button
                type="button"
                disabled={saveStatus === "saving"}
                onClick={() => void flushAndClose()}
                className="cursor-pointer px-3.5 py-1.5 rounded-lg font-medium hover:brightness-110 active:scale-[0.98] transition disabled:opacity-60"
                style={{
                  background: "var(--td-accent)",
                  color: "var(--td-on-accent)",
                }}
              >
                {saveStatus === "saving" ? "保存中…" : "完成"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
