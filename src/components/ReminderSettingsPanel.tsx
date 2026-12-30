// 设置页「提醒」分段面板：集「通道与勿扰」配置与「提醒规则与清理」于一体（替代被隐藏的提醒板卡片）
import { useCallback, useEffect, useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ExternalLink, Pause, Play, Search, Trash2, Check } from "lucide-react";
import {
  capsuleShow,
  listenRemindersUpdated,
  openReminderTarget,
  reminderAct,
  reminderCreateTest,
  reminderDelete,
  reminderQuery,
} from "../shared/ipc";
import type { ReminderView } from "../shared/ipc";
import { actionOccurrenceAt, unhandledFiredOccurrences } from "../shared/reminderOccurrence";
import type { DockSettings } from "../shared/types";
import { CAPSULE_COLLAPSED_HEIGHT, CAPSULE_COLLAPSED_WIDTH } from "./CapsuleCard";
import { ReminderSourceIcon } from "./ReminderSourceIcon";

type SectionTab = "settings" | "manage";
type FilterKey = "all" | "pending" | "expired" | "paused" | "archived";
type ConfirmAction =
  | null
  | { kind: "expired" }
  | { kind: "archived" }
  | { kind: "selected" };

interface ReminderSettingsPanelProps {
  settings: DockSettings;
  onUpdateSettings: (next: DockSettings) => void | Promise<unknown>;
  initialSection?: SectionTab;
}

/** 判定是否为「已过期的一次性提醒」（仍在 active 状态但时间已过或已无下次触发点） */
export function isExpiredOnceReminder(view: ReminderView, nowMs: number = Date.now()): boolean {
  if (view.state !== "active" || view.kind !== "once") {
    return false;
  }
  const target = view.nextFireAt ?? view.fireAt ?? null;
  if (!target) {
    return true;
  }
  const ts = Date.parse(target);
  return Number.isFinite(ts) && ts <= nowMs;
}

function formatReminderTime(iso: string | null | undefined): string {
  if (!iso) {
    return "无下次触发";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "时间格式异常";
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  if (sameDay) {
    return `今天 ${clock}`;
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`;
}

function sourceDisplayLabel(view: ReminderView): string {
  if (view.sourceKind === "ai") {
    return "AI 助手";
  }
  const name = view.sourceName?.trim();
  if (name) {
    return name;
  }
  if (view.sourceKind === "external") {
    return `外部·${view.producerCardId.replace(/^ext:/, "") || "应用"}`;
  }
  if (view.sourceKind === "plugin") {
    return "插件";
  }
  return "卡片";
}

export function ReminderSettingsPanel({
  settings,
  onUpdateSettings,
  initialSection = "settings",
}: ReminderSettingsPanelProps) {
  const [section, setSection] = useState<SectionTab>(initialSection);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);
  const [items, setItems] = useState<ReminderView[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionNotice, setActionNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<FilterKey>("all");
  const [keyword, setKeyword] = useState("");
  const [archivedOpen, setArchivedOpen] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const rows = await reminderQuery({ includeArchived: true });
      setItems(rows);
      setError(null);
      setSelectedIds((prev) => {
        if (prev.size === 0) {
          return prev;
        }
        const valid = new Set(rows.map((r) => r.id));
        const next = new Set<string>();
        prev.forEach((id) => {
          if (valid.has(id)) {
            next.add(id);
          }
        });
        return next;
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
    let stop: (() => void) | undefined;
    let disposed = false;
    void listenRemindersUpdated(() => {
      if (!disposed) {
        void refresh();
      }
    }).then((unlisten) => {
      if (disposed) {
        unlisten();
      } else {
        stop = unlisten;
      }
    }).catch(() => {});
    return () => {
      disposed = true;
      stop?.();
    };
  }, [refresh]);

  const classified = useMemo(() => {
    const nowMs = Date.now();
    const expired: ReminderView[] = [];
    const pending: ReminderView[] = [];
    const paused: ReminderView[] = [];
    const archived: ReminderView[] = [];
    for (const row of items) {
      if (row.state === "archived") {
        archived.push(row);
      } else if (row.state === "paused") {
        paused.push(row);
      } else if (isExpiredOnceReminder(row, nowMs)) {
        expired.push(row);
      } else {
        pending.push(row);
      }
    }
    return {
      expired,
      pending,
      paused,
      archived,
      activeTotal: expired.length + pending.length,
    };
  }, [items]);

  const matchesKeyword = useCallback(
    (row: ReminderView) => {
      const q = keyword.trim().toLowerCase();
      if (!q) {
        return true;
      }
      return (
        row.title.toLowerCase().includes(q) ||
        sourceDisplayLabel(row).toLowerCase().includes(q) ||
        (row.body ?? "").toLowerCase().includes(q)
      );
    },
    [keyword],
  );

  const filtered = useMemo(() => {
    const expired = classified.expired.filter(matchesKeyword);
    const pending = classified.pending.filter(matchesKeyword);
    const paused = classified.paused.filter(matchesKeyword);
    const archived = classified.archived.filter(matchesKeyword);
    return { expired, pending, paused, archived };
  }, [classified, matchesKeyword]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const runDeleteIds = useCallback(
    async (ids: string[], successLabel: string) => {
      if (ids.length === 0) {
        return;
      }
      setBusy(true);
      setError(null);
      setConfirmAction(null);
      let okCount = 0;
      let lastErr: string | null = null;
      for (const id of ids) {
        try {
          await reminderDelete(id);
          okCount += 1;
        } catch (err) {
          lastErr = err instanceof Error ? err.message : String(err);
        }
      }
      if (lastErr) {
        setError(`已删除 ${okCount}/${ids.length} 条，部分失败：${lastErr}`);
      } else {
        setActionNotice(`${successLabel}（共 ${okCount} 条）`);
      }
      setSelectedIds(new Set());
      await refresh();
      setBusy(false);
    },
    [refresh],
  );

  const runActSingle = useCallback(
    async (view: ReminderView, action: "done" | "pause" | "resume") => {
      setBusy(true);
      setError(null);
      try {
        await reminderAct({
          id: view.id,
          occurrenceAt: actionOccurrenceAt(view),
          action,
        });
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const runBatchPause = useCallback(async () => {
    const targets = items.filter((r) => selectedIds.has(r.id) && r.state === "active");
    if (targets.length === 0) {
      return;
    }
    setBusy(true);
    setError(null);
    let okCount = 0;
    for (const view of targets) {
      try {
        await reminderAct({
          id: view.id,
          occurrenceAt: actionOccurrenceAt(view),
          action: "pause",
        });
        okCount += 1;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    }
    setActionNotice(`已暂停 ${okCount} 条提醒`);
    setSelectedIds(new Set());
    await refresh();
    setBusy(false);
  }, [items, selectedIds, refresh]);

  const handlePreviewCapsule = () => {
    setPreviewNotice(null);
    void capsuleShow(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT)
      .then(() => setPreviewNotice("已显示胶囊预览（屏幕顶部居中）"))
      .catch((err: unknown) =>
        setPreviewNotice(err instanceof Error ? err.message : "预览胶囊失败"),
      );
  };

  const renderRow = (view: ReminderView, group: "expired" | "pending" | "paused" | "archived") => {
    const unhandledCount = view.state === "active" ? unhandledFiredOccurrences(view).length : 0;
    const displayTime =
      group === "expired"
        ? formatReminderTime(view.fireAt ?? view.nextFireAt)
        : group === "paused"
          ? "已暂停"
          : group === "archived"
            ? formatReminderTime(view.fireAt ?? view.nextFireAt)
            : formatReminderTime(view.nextFireAt ?? view.fireAt);
    const checked = selectedIds.has(view.id);
    return (
      <div
        key={view.id}
        data-testid={`reminder-manage-row-${view.id}`}
        className={`flex items-center gap-2.5 rounded-xl border td-border-soft td-surface-item px-3 py-2 text-xs ${
          group === "paused" || group === "archived" ? "opacity-75" : ""
        }`}
      >
        <input
          type="checkbox"
          className="td-checkbox"
          aria-label={`选择提醒 ${view.title}`}
          checked={checked}
          onChange={() => toggleSelect(view.id)}
        />
        <span
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.625rem] td-settings-accent-badge"
          title={view.producerCardId}
        >
          {(view.sourceKind === "ai" ||
            view.sourceKind === "external" ||
            view.sourceKind === "plugin") && (
            <ReminderSourceIcon tone={view.sourceKind} />
          )}
          <span>{sourceDisplayLabel(view)}</span>
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="truncate font-medium text-[var(--td-text-primary)]">{view.title}</span>
            {unhandledCount > 0 && group === "pending" && (
              <span className="shrink-0 rounded-full px-1.5 py-0.5 text-[0.5625rem] font-semibold td-error-surface">
                未处理 {unhandledCount}
              </span>
            )}
          </div>
          <div className="mt-0.5 truncate text-[0.625rem] text-[var(--td-text-muted)]">
            {displayTime} · {view.kind === "recurring" ? "周期" : "一次性"}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {view.openTarget && (
            <button
              type="button"
              title="打开目标链接或路径"
              onClick={() => void openReminderTarget(view.openTarget!).catch(() => {})}
              className="rounded-lg border td-border-soft px-1.5 py-1 text-[0.625rem] text-[var(--td-accent)] hover:td-surface-hover"
            >
              <ExternalLink size={12} aria-hidden="true" />
            </button>
          )}
          {group === "pending" && unhandledCount > 0 && (
            <button
              type="button"
              data-testid={`reminder-done-${view.id}`}
              disabled={busy}
              onClick={() => void runActSingle(view, "done")}
              className="inline-flex items-center gap-0.5 rounded-lg border td-border-soft px-2 py-1 text-[0.625rem] font-medium text-[var(--td-success)] hover:td-surface-hover disabled:opacity-50"
            >
              <Check size={11} aria-hidden="true" />
              <span>完成本次</span>
            </button>
          )}
          {(group === "pending" || group === "paused") && (
            <button
              type="button"
              title={group === "paused" ? "恢复提醒" : "暂停提醒"}
              disabled={busy}
              onClick={() => void runActSingle(view, group === "paused" ? "resume" : "pause")}
              className="grid h-6 w-6 place-items-center rounded-lg text-[var(--td-text-muted)] hover:td-surface-hover hover:text-[var(--td-text-primary)] disabled:opacity-50"
            >
              {group === "paused" ? <Play size={12} aria-hidden="true" /> : <Pause size={12} aria-hidden="true" />}
            </button>
          )}
          <button
            type="button"
            title="删除这条提醒"
            aria-label={`删除提醒 ${view.title}`}
            disabled={busy}
            onClick={() => void runDeleteIds([view.id], "已删除")}
            className="grid h-6 w-6 place-items-center rounded-lg text-[var(--td-text-muted)] hover:td-error-surface disabled:opacity-50"
          >
            <Trash2 size={12} aria-hidden="true" />
          </button>
        </div>
      </div>
    );
  };

  const showExpiredGroup = (filter === "all" || filter === "expired") && filtered.expired.length > 0;
  const showPendingGroup = (filter === "all" || filter === "pending") && filtered.pending.length > 0;
  const showPausedGroup = (filter === "all" || filter === "paused") && filtered.paused.length > 0;
  const showArchivedGroup = (filter === "all" || filter === "archived") && filtered.archived.length > 0;
  const totalShown =
    (showExpiredGroup ? filtered.expired.length : 0) +
    (showPendingGroup ? filtered.pending.length : 0) +
    (showPausedGroup ? filtered.paused.length : 0) +
    (showArchivedGroup ? filtered.archived.length : 0);

  return (
    <div className="space-y-4">
      <div
        className="inline-flex rounded-xl border td-border-soft td-surface p-1 gap-1"
        role="tablist"
        aria-label="提醒设置分组"
      >
        {(
          [
            { id: "settings" as const, label: "通道与勿扰" },
            {
              id: "manage" as const,
              label:
                classified.expired.length > 0
                  ? `提醒规则与清理 (${classified.activeTotal} · ${classified.expired.length} 过期)`
                  : `提醒规则与清理 (${classified.activeTotal})`,
            },
          ] as const
        ).map((tab) => {
          const active = section === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              data-testid={`reminder-section-${tab.id}`}
              aria-selected={active}
              onClick={() => setSection(tab.id)}
              className={`rounded-lg px-3.5 py-1.5 text-[0.75rem] font-medium transition ${
                active
                  ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
                  : "text-[var(--td-text-secondary)] hover:td-surface-hover"
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {section === "settings" && (
        <>
          <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold">提醒通道</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  到点提醒走哪条路；卡片自己的设置优先级更高，这里是全局默认
                </p>
              </div>
              <button
                type="button"
                data-testid="reminder-send-test"
                onClick={() => {
                  setTestNotice("已发送，15 秒后到点");
                  void reminderCreateTest()
                    .then(() => setTestNotice("已发送，15 秒后到点，留意屏幕顶部"))
                    .catch((err: unknown) =>
                      setTestNotice(err instanceof Error ? err.message : "发送测试提醒失败"),
                    );
                }}
                className="shrink-0 rounded-lg border td-border-soft px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] hover:text-[var(--td-text-primary)] transition"
              >
                发送测试（15 秒后）
              </button>
            </div>
            {testNotice && (
              <div className="text-[0.6875rem] text-[var(--td-accent)]">{testNotice}</div>
            )}
            <div className="space-y-2">
              {[
                {
                  value: "auto" as const,
                  label: "自动",
                  desc: "能用胶囊就走胶囊；全屏、勿扰或胶囊不可用时退回 Windows 通知中心",
                  recommended: true,
                },
                {
                  value: "capsule" as const,
                  label: "只走胶囊",
                  desc: "不弹系统通知；胶囊暂时不可用时记成未读，恢复后显示",
                  recommended: false,
                },
                {
                  value: "system" as const,
                  label: "只走系统通知",
                  desc: "完全不弹胶囊，所有提醒进通知中心",
                  recommended: false,
                },
              ].map((option) => {
                const active = (settings.reminders?.defaultDelivery ?? "auto") === option.value;
                return (
                  <button
                    key={option.value}
                    type="button"
                    data-testid={`reminder-channel-${option.value}`}
                    onClick={() =>
                      void onUpdateSettings({
                        ...settings,
                        reminders: {
                          ...(settings.reminders ?? {}),
                          defaultDelivery: option.value,
                        },
                      })
                    }
                    className={`w-full text-left flex items-start gap-2.5 rounded-xl border px-3 py-2.5 ${
                      active
                        ? "border-[var(--td-accent)] td-surface-item"
                        : "td-border-soft hover:border-[var(--td-accent)]"
                    }`}
                  >
                    <span
                      className={`mt-0.5 h-3.5 w-3.5 shrink-0 rounded-full border ${
                        active ? "border-[4px] border-[var(--td-accent)]" : "border-[var(--td-text-muted)]"
                      }`}
                    />
                    <span className="min-w-0">
                      <span className="flex items-center gap-1.5 font-semibold">
                        {option.label}
                        {option.recommended && (
                          <span className="rounded-full td-surface-item px-1.5 py-0.5 text-[0.5625rem] font-semibold text-[var(--td-accent)]">
                            推荐
                          </span>
                        )}
                      </span>
                      <span className="mt-0.5 block text-[0.6875rem] text-[var(--td-text-secondary)]">
                        {option.desc}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          </section>

          <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold">勿扰时段</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  时段内的提醒只进通知中心；结束后胶囊会带着未读角标回来
                </p>
              </div>
              <input
                type="checkbox"
                className="td-switch"
                data-testid="reminder-quiet-toggle"
                checked={settings.reminders?.quietHours?.enabled ?? false}
                onChange={(e) =>
                  void onUpdateSettings({
                    ...settings,
                    reminders: {
                      ...(settings.reminders ?? {}),
                      quietHours: {
                        enabled: e.target.checked,
                        start: settings.reminders?.quietHours?.start ?? "22:00",
                        end: settings.reminders?.quietHours?.end ?? "07:00",
                      },
                    },
                  })
                }
              />
            </div>
            <div className="flex items-center justify-between gap-4 border-t td-border-soft pt-3">
              <div>
                <div className="font-medium">时段</div>
                <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">支持跨零点，例如 22:00 — 07:00</div>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  type="time"
                  className="rounded-lg border td-border-soft px-2 py-1"
                  value={settings.reminders?.quietHours?.start ?? "22:00"}
                  onChange={(e) =>
                    void onUpdateSettings({
                      ...settings,
                      reminders: {
                        ...(settings.reminders ?? {}),
                        quietHours: {
                          enabled: settings.reminders?.quietHours?.enabled ?? false,
                          start: e.target.value,
                          end: settings.reminders?.quietHours?.end ?? "07:00",
                        },
                      },
                    })
                  }
                />
                <span className="text-[var(--td-text-muted)]">—</span>
                <input
                  type="time"
                  className="rounded-lg border td-border-soft px-2 py-1"
                  value={settings.reminders?.quietHours?.end ?? "07:00"}
                  onChange={(e) =>
                    void onUpdateSettings({
                      ...settings,
                      reminders: {
                        ...(settings.reminders ?? {}),
                        quietHours: {
                          enabled: settings.reminders?.quietHours?.enabled ?? false,
                          start: settings.reminders?.quietHours?.start ?? "22:00",
                          end: e.target.value,
                        },
                      },
                    })
                  }
                />
              </div>
            </div>
          </section>

          <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-3">
            <div>
              <h2 className="text-sm font-semibold">新建提醒的默认值</h2>
              <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                卡片里没有单独设置时用它；已有提醒不会被改写
              </p>
            </div>
            <div className="flex items-center justify-between gap-4 border-t td-border-soft pt-3">
              <div>
                <div className="font-medium">默认提前量</div>
                <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">在设定的时间点之前多少分钟提醒</div>
              </div>
              <select
                className="rounded-lg border td-border-soft px-2 py-1"
                data-testid="reminder-lead"
                value={String(settings.reminders?.defaultLeadMinutes ?? 0)}
                onChange={(e) =>
                  void onUpdateSettings({
                    ...settings,
                    reminders: {
                      ...(settings.reminders ?? {}),
                      defaultLeadMinutes: Number(e.target.value),
                    },
                  })
                }
              >
                <option value="0">不提前</option>
                <option value="5">提前 5 分钟</option>
                <option value="10">提前 10 分钟</option>
                <option value="30">提前 30 分钟</option>
              </select>
            </div>
          </section>

          <section className="rounded-2xl td-surface p-5 border td-border-soft space-y-3">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h2 className="text-sm font-semibold">胶囊</h2>
                <p className="text-[0.6875rem] text-[var(--td-text-secondary)] mt-0.5">
                  屏幕顶部居中的那条提醒，不抢焦点、不占任务栏
                </p>
              </div>
              <input
                type="checkbox"
                className="td-switch"
                data-testid="reminder-capsule-toggle"
                checked={settings.reminders?.capsuleEnabled ?? true}
                onChange={(e) =>
                  void onUpdateSettings({
                    ...settings,
                    reminders: {
                      ...(settings.reminders ?? {}),
                      capsuleEnabled: e.target.checked,
                    },
                  })
                }
              />
            </div>
            <label className="mt-3 flex items-center justify-between gap-3 border-t td-border-soft pt-3">
              <div>
                <div className="font-medium">胶囊常驻显示</div>
                <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                  开启后一直挂在屏幕顶部；关闭时无提醒 5 分钟后自动回收释放资源
                </div>
              </div>
              <input
                type="checkbox"
                data-testid="reminder-capsule-pinned"
                checked={settings.reminders?.capsulePinned ?? false}
                onChange={(event) =>
                  void onUpdateSettings({
                    ...settings,
                    reminders: {
                      ...(settings.reminders ?? {}),
                      capsulePinned: event.target.checked,
                    },
                  })
                }
                className="td-switch"
              />
            </label>
            <div className="flex items-center justify-between gap-3 border-t td-border-soft pt-3">
              <div className="text-[0.6875rem] text-[var(--td-text-secondary)]">
                {previewNotice ?? "不确定胶囊位置或样式时，可立即弹出折叠预览"}
              </div>
              <button
                type="button"
                data-testid="reminder-capsule-preview"
                onClick={handlePreviewCapsule}
                className="shrink-0 rounded-lg border td-border-soft px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--td-text-secondary)] hover:border-[var(--td-accent)] hover:text-[var(--td-text-primary)] transition"
              >
                立即预览胶囊
              </button>
            </div>
          </section>
        </>
      )}

      {section === "manage" && (
        <div className="space-y-3">
          {/* 汇总指标条（点击快捷筛选） */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            {(
              [
                { key: "pending" as const, label: "待处理", count: classified.pending.length },
                { key: "expired" as const, label: "已过期", count: classified.expired.length, danger: classified.expired.length > 0 },
                { key: "paused" as const, label: "已暂停", count: classified.paused.length },
                { key: "archived" as const, label: "已归档", count: classified.archived.length },
              ] as Array<{ key: FilterKey; label: string; count: number; danger?: boolean }>
            ).map((card) => {
              const active = filter === card.key;
              return (
                <button
                  key={card.key}
                  type="button"
                  data-testid={`reminder-stat-${card.key}`}
                  onClick={() => {
                    setFilter(card.key);
                    if (card.key === "archived") {
                      setArchivedOpen(true);
                    }
                  }}
                  className={`rounded-2xl border p-3 text-left transition ${
                    active
                      ? "border-[var(--td-accent)] td-surface-item"
                      : "td-border-soft td-surface hover:border-[var(--td-accent)]"
                  }`}
                >
                  <div className="text-[0.6875rem] text-[var(--td-text-muted)]">{card.label}</div>
                  <div
                    className={`mt-1 text-xl font-semibold tabular-nums ${
                      card.danger ? "text-[var(--td-danger)]" : "text-[var(--td-text-primary)]"
                    }`}
                  >
                    {card.count}
                  </div>
                </button>
              );
            })}
          </div>

          <section className="rounded-2xl td-surface p-4 border td-border-soft space-y-3">
            {/* 工具栏：筛选胶囊 + 搜索 + 批量清理 */}
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  ["all", `全部 ${items.length}`],
                  ["pending", `待处理 ${classified.pending.length}`],
                  ["expired", `已过期 ${classified.expired.length}`],
                  ["paused", `已暂停 ${classified.paused.length}`],
                  ["archived", `已归档 ${classified.archived.length}`],
                ] as Array<[FilterKey, string]>
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  data-testid={`reminder-filter-${key}`}
                  onClick={() => {
                    setFilter(key);
                    if (key === "archived") {
                      setArchivedOpen(true);
                    }
                  }}
                  className={`rounded-full px-2.5 py-1 text-[0.6875rem] font-medium transition ${
                    filter === key
                      ? "bg-[var(--td-accent)] text-[var(--td-on-accent)]"
                      : "td-surface-item text-[var(--td-text-secondary)] hover:td-surface-hover"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search
                  size={13}
                  className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--td-text-muted)]"
                  aria-hidden="true"
                />
                <input
                  type="search"
                  data-testid="reminder-search"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  placeholder="搜索提醒标题或来源…"
                  className="w-full rounded-lg border td-border-soft td-input-surface py-1.5 pl-8 pr-2.5 text-xs outline-none focus:border-[var(--td-accent)]"
                />
              </div>

              {confirmAction?.kind === "expired" ? (
                <div className="inline-flex items-center gap-1.5 text-[0.6875rem]">
                  <span className="text-[var(--td-danger)]">删除 {classified.expired.length} 条过期提醒？</span>
                  <button
                    type="button"
                    data-testid="reminder-confirm-clean-expired"
                    disabled={busy}
                    onClick={() =>
                      void runDeleteIds(
                        classified.expired.map((r) => r.id),
                        "已清理过期提醒",
                      )
                    }
                    className="rounded-lg bg-[var(--td-danger)] px-2.5 py-1 font-medium text-[var(--td-on-accent)] disabled:opacity-50"
                  >
                    确认
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="rounded-lg border td-border-soft px-2 py-1 text-[var(--td-text-secondary)]"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="reminder-clean-expired"
                  disabled={busy || classified.expired.length === 0}
                  onClick={() => setConfirmAction({ kind: "expired" })}
                  className="rounded-lg border td-border-soft px-2.5 py-1.5 text-[0.6875rem] font-medium text-[var(--td-danger)] hover:td-error-surface disabled:opacity-40"
                >
                  清理已过期 ({classified.expired.length})
                </button>
              )}

              {confirmAction?.kind === "archived" ? (
                <div className="inline-flex items-center gap-1.5 text-[0.6875rem]">
                  <span className="text-[var(--td-danger)]">清空 {classified.archived.length} 条归档？</span>
                  <button
                    type="button"
                    data-testid="reminder-confirm-clean-archived"
                    disabled={busy}
                    onClick={() =>
                      void runDeleteIds(
                        classified.archived.map((r) => r.id),
                        "已清空归档提醒",
                      )
                    }
                    className="rounded-lg bg-[var(--td-danger)] px-2.5 py-1 font-medium text-[var(--td-on-accent)] disabled:opacity-50"
                  >
                    确认
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmAction(null)}
                    className="rounded-lg border td-border-soft px-2 py-1 text-[var(--td-text-secondary)]"
                  >
                    取消
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  data-testid="reminder-clean-archived"
                  disabled={busy || classified.archived.length === 0}
                  onClick={() => setConfirmAction({ kind: "archived" })}
                  className="rounded-lg border td-border-soft px-2.5 py-1.5 text-[0.6875rem] font-medium text-[var(--td-text-secondary)] hover:td-error-surface disabled:opacity-40"
                >
                  清空归档 ({classified.archived.length})
                </button>
              )}
            </div>

            {actionNotice && (
              <div className="rounded-lg td-success-surface px-2.5 py-1.5 text-[0.6875rem]">
                {actionNotice}
              </div>
            )}
            {error && (
              <div className="rounded-lg td-error-surface px-2.5 py-1.5 text-[0.6875rem]">
                {error}
              </div>
            )}

            <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1">
              {loading && items.length === 0 && (
                <div className="py-10 text-center text-xs text-[var(--td-text-muted)]">正在读取提醒列表…</div>
              )}
              {!loading && totalShown === 0 && (
                <div className="py-10 text-center text-xs text-[var(--td-text-muted)]">
                  当前筛选下没有提醒记录
                </div>
              )}

              {showExpiredGroup && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-0.5">
                    <span className="text-[0.6875rem] font-semibold text-[var(--td-danger)]">
                      已过期一次性 ({filtered.expired.length})
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmAction({ kind: "expired" })}
                      className="text-[0.625rem] text-[var(--td-danger)] hover:underline disabled:opacity-50"
                    >
                      全部删除
                    </button>
                  </div>
                  {filtered.expired.map((row) => renderRow(row, "expired"))}
                </div>
              )}

              {showPendingGroup && (
                <div className="space-y-1.5">
                  <div className="px-0.5 text-[0.6875rem] font-semibold text-[var(--td-text-secondary)]">
                    待处理 ({filtered.pending.length})
                  </div>
                  {filtered.pending.map((row) => renderRow(row, "pending"))}
                </div>
              )}

              {showPausedGroup && (
                <div className="space-y-1.5">
                  <div className="px-0.5 text-[0.6875rem] font-semibold text-[var(--td-text-muted)]">
                    已暂停 ({filtered.paused.length})
                  </div>
                  {filtered.paused.map((row) => renderRow(row, "paused"))}
                </div>
              )}

              {showArchivedGroup && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between px-0.5">
                    <button
                      type="button"
                      data-testid="reminder-toggle-archived"
                      onClick={() => setArchivedOpen((prev) => !prev)}
                      className="inline-flex items-center gap-1 text-[0.6875rem] font-semibold text-[var(--td-text-muted)] hover:text-[var(--td-text-primary)]"
                    >
                      {archivedOpen || filter === "archived" ? (
                        <ChevronDown size={13} aria-hidden="true" />
                      ) : (
                        <ChevronRight size={13} aria-hidden="true" />
                      )}
                      <span>已归档 ({filtered.archived.length})</span>
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setConfirmAction({ kind: "archived" })}
                      className="text-[0.625rem] text-[var(--td-text-muted)] hover:text-[var(--td-danger)] disabled:opacity-50"
                    >
                      清空归档
                    </button>
                  </div>
                  {(archivedOpen || filter === "archived") &&
                    filtered.archived.map((row) => renderRow(row, "archived"))}
                </div>
              )}
            </div>

            {selectedIds.size > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border td-border-soft td-surface-item px-3 py-2 text-xs">
                <span className="text-[var(--td-text-secondary)]">已选 {selectedIds.size} 项</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void runBatchPause()}
                    className="rounded-lg border td-border-soft px-2.5 py-1 text-[0.6875rem] text-[var(--td-text-primary)] hover:td-surface-hover disabled:opacity-50"
                  >
                    批量暂停
                  </button>
                  {confirmAction?.kind === "selected" ? (
                    <>
                      <button
                        type="button"
                        data-testid="reminder-confirm-batch-delete"
                        disabled={busy}
                        onClick={() => void runDeleteIds([...selectedIds], "已批量删除")}
                        className="rounded-lg bg-[var(--td-danger)] px-2.5 py-1 text-[0.6875rem] font-medium text-[var(--td-on-accent)] disabled:opacity-50"
                      >
                        确认删除
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmAction(null)}
                        className="rounded-lg border td-border-soft px-2 py-1 text-[0.6875rem] text-[var(--td-text-secondary)]"
                      >
                        取消
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      data-testid="reminder-batch-delete"
                      disabled={busy}
                      onClick={() => setConfirmAction({ kind: "selected" })}
                      className="rounded-lg border td-border-soft px-2.5 py-1 text-[0.6875rem] text-[var(--td-danger)] hover:td-error-surface disabled:opacity-50"
                    >
                      批量删除
                    </button>
                  )}
                </div>
              </div>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
