// 提醒胶囊窗口：事件驱动显示，到点展开、15 秒无操作收起、未读清零后消隐
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import {
  capsuleHide,
  capsuleShow,
  listPlugins,
  listenReminderDue,
  listenRemindersUpdated,
  listenSettingsUpdated,
  loadSettings,
  openReminderTarget,
  openSettingsWindow,
  reminderAct,
  reminderQuery,
  revealCard,
} from "../shared/ipc";
import { actionOccurrenceAt } from "../shared/reminderOccurrence";
import type { LoadedPlugin, ReminderView } from "../shared/ipc";
import type { DockSettings } from "../shared/types";
import {
  BUILTIN_FALLBACK_THEMES,
  applyThemeTokens,
  clampCapsuleFontScale,
  resolveActiveTheme,
  resolveAvailableThemes,
  resolveThemeAppearance,
} from "../shared/themeEngine";
import {
  CAPSULE_COLLAPSED_HEIGHT,
  CAPSULE_COLLAPSED_WIDTH,
  CAPSULE_EXPANDED_WIDTH,
  CapsuleCard,
  capsuleExpandedHeight,
  capsuleReducer,
  countCapsuleGroupHeaders,
  initialCapsuleState,
} from "../components/CapsuleCard";
import { DeckTooltipHost } from "../components/DeckTooltipHost";

/** 展开后多久自动收起（毫秒） */
const AUTO_COLLAPSE_MS = 15_000;
/** 只看未来 10 分钟内要到点的提醒：提前量已折算进 fireAt，这里不能再叠加 */
const LOOKAHEAD_MS = 10 * 60 * 1000;

export function CapsuleApp() {
  const [state, dispatch] = useReducer(capsuleReducer, initialCapsuleState);
  const [items, setItems] = useState<ReminderView[]>([]);
  const [settings, setSettings] = useState<DockSettings | null>(null);
  const [plugins, setPlugins] = useState<LoadedPlugin[]>([]);
  const collapseTimer = useRef<number | null>(null);
  /** 展开态标记 ref，供 items.length 缩减时决定是否调整展开高度 */
  const expandedRef = useRef(false);
  expandedRef.current = state.expanded;
  /** 上一帧待提醒条数：区分「0→N 首次弹出」与「N→M 消解缩窗」 */
  const prevItemCountRef = useRef(0);
  /** 胶囊常驻：没有待提醒时也保持折叠显示，不自动隐藏/销毁 */
  const pinned = settings?.reminders?.capsulePinned ?? false;
  const pinnedRef = useRef(false);
  pinnedRef.current = pinned;
  /** 鼠标是否停在胶囊上：悬停期间不启动自动收起 */
  const hoveringRef = useRef(false);
  /** 胶囊从何时开始隐藏，用于空闲自毁 */
  const hiddenSince = useRef<number | null>(null);
  /** 正在提交动作的那一条：给即时反馈并防连点 */
  const [busyId, setBusyId] = useState<string | null>(null);

  const clearCollapseTimer = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
  }, []);

  /** 没有待提醒时同步窗口形态：常驻缩回 220×44 并居中，非常驻缩回后隐藏 */
  const syncEmptyWindow = useCallback(async (isPinned: boolean) => {
    if (isPinned) {
      await capsuleShow(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
      return;
    }
    await applyWindowSize(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
    await capsuleHide();
  }, []);

  const activeTheme = useMemo(() => {
    if (!settings) {
      return BUILTIN_FALLBACK_THEMES[0];
    }
    const available = resolveAvailableThemes(plugins, settings.enabledPlugins);
    return resolveActiveTheme(available, settings.themeId);
  }, [plugins, settings]);

  // 主题：与其它窗口同一套令牌，透明度完全跟随全局设置
  useEffect(() => {
    if (!settings) {
      return;
    }
    applyThemeTokens(document, activeTheme.tokens, activeTheme.css, {
      alpha: settings.cardOpacity,
      fontFamily: settings.fontFamily,
      fontScale: settings.fontScale,
      appearance: resolveThemeAppearance(activeTheme),
    });
    // 胶囊是固定尺寸窗口（折叠态 220×44 / 展开态 380px 宽），
    // 字号缩放必须单独封顶 0.95 ~ 1.08，否则大字号会把动作按钮挤出边界。
    // 这里用内联样式覆写根字号：rem 只认根字号，靠父元素 font-size 压不住。
    document.documentElement.style.fontSize = `calc(16px * ${clampCapsuleFontScale(
      settings.fontScale,
    )})`;
  }, [activeTheme, settings]);

  /** 拉取「已到点未处理 + 未来 10 分钟内到点」的提醒 */
  const refresh = useCallback(async () => {
    try {
      const rows = await reminderQuery({});
      const now = Date.now();
      // 待处理 = 已到点但没处理（fired 且无 done/skip/snooze），或未来 10 分钟内要到点的
      const handledAt = (row: ReminderView) =>
        new Set(
          row.occurrences
            .filter(
              (occurrence) =>
                occurrence.state === "done" ||
                occurrence.state === "skipped" ||
                occurrence.state === "snoozed",
            )
            .map((occurrence) => occurrence.at),
        );
      const pending = rows
        .filter((row) => row.state === "active")
        .filter((row) => {
          const handled = handledAt(row);
          const unhandledFired = row.occurrences.some(
            (occurrence) => occurrence.state === "fired" && !handled.has(occurrence.at),
          );
          if (unhandledFired) {
            return true;
          }
          const next = row.nextFireAt ? Date.parse(row.nextFireAt) : Number.NaN;
          if (!Number.isFinite(next) || next - now > LOOKAHEAD_MS) {
            return false;
          }
          return !handled.has(row.nextFireAt ?? "");
        })
        .sort((left, right) => {
          const leftAt = left.nextFireAt ? Date.parse(left.nextFireAt) : 0;
          const rightAt = right.nextFireAt ? Date.parse(right.nextFireAt) : 0;
          return leftAt - rightAt;
        });
      setItems(pending);
      dispatch({ type: "sync", unread: pending.length });
      if (pending.length === 0) {
        clearCollapseTimer();
        await syncEmptyWindow(pinnedRef.current);
      }
      return pending;
    } catch {
      // 非 Tauri 环境下静默降级
      return [];
    }
  }, [clearCollapseTimer, syncEmptyWindow]);

  // 初始加载设置与插件，然后拉一次数据
  useEffect(() => {
    void (async () => {
      try {
        const [nextSettings, nextPlugins] = await Promise.all([loadSettings(), listPlugins()]);
        pinnedRef.current = nextSettings.reminders?.capsulePinned ?? false;
        setSettings(nextSettings);
        setPlugins(nextPlugins);
      } catch {
        // 忽略：测试或受限环境
      }
      await refresh();
    })();
  }, [refresh]);

  const scheduleCollapse = useCallback(() => {
    if (collapseTimer.current !== null) {
      window.clearTimeout(collapseTimer.current);
      collapseTimer.current = null;
    }
    // 鼠标还在胶囊上就别计时：用户很可能正要点击按钮
    if (hoveringRef.current) {
      return;
    }
    collapseTimer.current = window.setTimeout(() => {
      dispatch({ type: "collapse" });
      void capsuleShow(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
    }, AUTO_COLLAPSE_MS);
  }, []);

  // 订阅数据变动与设置变动
  useEffect(() => {
    const unlisteners: Array<Promise<() => void>> = [
      listenRemindersUpdated(() => void refresh()),
      listenSettingsUpdated((nextSettings) => {
        pinnedRef.current = nextSettings.reminders?.capsulePinned ?? false;
        setSettings(nextSettings);
        void refresh();
      }),
      listenReminderDue(async (payload) => {
        dispatch({ type: "due", id: payload.id ?? payload.entryId });
        const pending = await refresh();
        // 全屏 / 勿扰 / 不支持胶囊时后端只发系统通知，这里不再弹窗打扰
        if (payload.delivery === "system") {
          return;
        }
        if (pending.length === 0) {
          await syncEmptyWindow(pinnedRef.current);
          return;
        }
        const height = capsuleExpandedHeight(pending.length, countCapsuleGroupHeaders(pending));
        await capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
        scheduleCollapse();
      }),
    ];
    return () => {
      void Promise.all(unlisteners).then((fns) => fns.forEach((fn) => fn()));
    };
  }, [refresh, scheduleCollapse, syncEmptyWindow]);


  // 窗口刚创建时事件可能已错过：从 0 条进入待处理时主动弹出；仅条数增减时只调整高度不重复 show
  useEffect(() => {
    const prev = prevItemCountRef.current;
    prevItemCountRef.current = items.length;
    if (items.length === 0) {
      return;
    }
    const height = capsuleExpandedHeight(items.length, countCapsuleGroupHeaders(items));
    if (prev === 0) {
      dispatch({ type: "expand" });
      void capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
      scheduleCollapse();
    } else if (expandedRef.current) {
      void applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
    }
    // 只在条数变化时触发，避免用户手动收起后被立刻弹开
  }, [items.length, scheduleCollapse]);

  const expand = useCallback(async () => {
    dispatch({ type: "expand" });
    const height = capsuleExpandedHeight(items.length, countCapsuleGroupHeaders(items));
    await capsuleShow(CAPSULE_EXPANDED_WIDTH, height);
    scheduleCollapse();
  }, [items.length, scheduleCollapse]);

  const collapse = useCallback(async () => {
    clearCollapseTimer();
    dispatch({ type: "collapse" });
    await capsuleShow(CAPSULE_COLLAPSED_WIDTH, CAPSULE_COLLAPSED_HEIGHT);
  }, [clearCollapseTimer]);

  const act = useCallback(
    async (item: ReminderView, action: "done" | "skip" | "snooze", minutes = 10) => {
      // 必须携带界面上那条「已到点」的 occurrence_at：
      // 事件按 (提醒 id, 触发点, 动作) 归并，带错时间点就等于没处理，界面会原样留着这条。
      const occurrenceAt = actionOccurrenceAt(item);
      // 立刻进入"处理中"：用户点了就有反馈，也挡住连点发出的重复请求
      setBusyId(item.id);
      try {
        await reminderAct({
          id: item.id,
          occurrenceAt,
          action,
          note:
            action === "snooze"
              ? new Date(Date.now() + minutes * 60_000).toISOString()
              : undefined,
        });
        // 只有"完成"才算消解一条；稍后 / 跳过之后这条仍然待处理。
        // 之前这里无条件 dispatch resolved，会让 unread 归零并把胶囊压回折叠态，
        // 用户看到的就是"按钮点了没反应、胶囊反而缩回去"。
        if (action === "done") {
          dispatch({ type: "resolved", id: item.id });
        }
        // 用本次 refresh 的真实结果判断是否还有待处理项，避免读到旧闭包里的 items
        const pending = await refresh();
        if (pending.length > 0) {
          // 还有待处理项：保持展开并把窗口尺寸校正回展开态，不依赖上一帧状态
          dispatch({ type: "expand" });
          const height = capsuleExpandedHeight(pending.length, countCapsuleGroupHeaders(pending));
          await applyWindowSize(CAPSULE_EXPANDED_WIDTH, height);
        }
      } catch {
        // 失败时保持现状，等待下一次刷新
      } finally {
        // 无论成功失败都要解除"处理中"，否则四个按钮会永久禁用，看起来像点不动
        setBusyId(null);
      }
    },
    [refresh],
  );

  const openSource = useCallback(
    async (item: ReminderView) => {
      if (item.openTarget) {
        await openReminderTarget(item.openTarget).catch(() => {});
      } else if (item.sourceKind !== "external") {
        await revealCard(item.producerCardId);
      } else {
        await openSettingsWindow("reminders");
      }
      clearCollapseTimer();
      dispatch({ type: "collapse" });
      await syncEmptyWindow(pinnedRef.current);
    },
    [clearCollapseTimer, syncEmptyWindow],
  );

  // 隐藏超过 5 分钟自毁窗口：下次到点由 ensure_capsule_window 重新创建，避免常驻空窗口
  useEffect(() => {
    if (state.visible) {
      hiddenSince.current = null;
      return;
    }
    if (hiddenSince.current === null) {
      hiddenSince.current = Date.now();
    }
    const timer = window.setInterval(() => {
      if (pinnedRef.current) {
        return;
      }
      if (hiddenSince.current !== null && Date.now() - hiddenSince.current > 5 * 60_000) {
        void getCurrentWindow()
          .destroy()
          .catch(() => {});
      }
    }, 60_000);
    return () => window.clearInterval(timer);
  }, [state.visible]);

  return (
    <div
      className="h-full w-full"
      onMouseEnter={() => {
        hoveringRef.current = true;
        clearCollapseTimer();
      }}
      onMouseLeave={() => {
        hoveringRef.current = false;
        if (state.expanded) {
          scheduleCollapse();
        }
      }}
    >
      <CapsuleCard
        items={items}
        state={state}
        pinned={pinned}
        busyId={busyId}
        onExpand={() => void expand()}
        onCollapse={() => void collapse()}
        onAct={(item, action, minutes) => void act(item, action, minutes)}
        onOpenSource={(item) => void openSource(item)}
        onOpenSettings={() => void openSettingsWindow("reminders")}
      />
      <DeckTooltipHost />
    </div>
  );
}

/** 只改高度，宽度固定 380（折叠态在窗口内居中） */
async function applyWindowSize(width: number, height: number) {
  try {
    const window = getCurrentWindow();
    await window.setSize(new LogicalSize(width, height));
  } catch {
    // 非 Tauri 环境忽略
  }
}
