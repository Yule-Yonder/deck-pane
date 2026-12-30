// 桌面布局历史记录引擎，恢复几何位置和快捷整理布局，不回滚业务数据。
import { readOrganizerLayout, readOrbitStyle, readWallpaper } from "./organizerLayout";
import { clampOrganizerTileSize } from "./metroTileStyle";
import { desktopRectsOverlap, findEmptyDesktopSlot } from "./layoutEngine";
import { PITCH } from "./layoutTokens";
import { migrateLegacyRect } from "./viewportMigration";
import { placeWithVerticalExpansion } from "./smartSlot";
import type {
  CardInstance,
  LayoutHistoryCardSnapshot,
  LayoutHistoryEntry,
  LayoutHistoryReason,
  LayoutHistoryWorkspaceSnapshot,
} from "./types";

export const MAX_LAYOUT_HISTORY = 20;
/** 经典 Bento 比例/装箱修复后的布局版本；主题切换自动恢复只接受该版本及以上的快照。 */
export const LAYOUT_HISTORY_LAYOUT_VERSION = 2;
/** 连续手拖/缩放合并窗口（ms）：窗口期内的连贯调整仅保留进入本轮调整前的那一次快照 */
export const MANUAL_MERGE_WINDOW_MS = 30_000;
/** 认定布局发生有效变化的最小像素位移/尺寸变化阈值 */
const MIN_PIXEL_CHANGE = 8;
/** 微调阈值：位移不超过 2 个节距（64px），尺寸每边不超过 1 个节距（32px） */
export const MICRO_MOVE_PX = 2 * PITCH;
export const MICRO_RESIZE_PX = PITCH;

const MECHANICAL_REEL_LAYOUT_KEY = "td_mechanical_reel_layout_v1";
const MECHANICAL_REEL_FOCUS_KEY = "td_mechanical_reel_focus";
const MECHANICAL_REEL_VARIANT_KEY = "td_mechanical_reel_variant";
const MECHANICAL_TRAY_CAPACITY = 3;

/** 读取机械卡栈主题当前的左右分区/焦点（localStorage 与桌面窗口共享） */
function readMechanicalReelSnapshot(
  cards: CardInstance[],
  theme?: LayoutHistoryThemeMeta,
): NonNullable<LayoutHistoryEntry["mechanicalReel"]> | undefined {
  const isMechanical =
    theme?.layoutId === "builtin.mechanical-reel" || theme?.id === "mechanical-reel";
  if (!isMechanical) return undefined;
  const visibleIds = cards.filter((card) => !card.hidden).map((card) => card.id);
  const visibleSet = new Set(visibleIds);
  let storedTray: string[] = [];
  let storedQueue: string[] = [];
  let focusId: string | null = null;
  let variant = "cardstack";
  try {
    const raw = window.localStorage.getItem(MECHANICAL_REEL_LAYOUT_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as { tray?: unknown; queue?: unknown };
      if (Array.isArray(parsed.tray)) {
        storedTray = parsed.tray.filter((id): id is string => typeof id === "string");
      }
      if (Array.isArray(parsed.queue)) {
        storedQueue = parsed.queue.filter((id): id is string => typeof id === "string");
      }
    }
    const storedFocus = window.localStorage.getItem(MECHANICAL_REEL_FOCUS_KEY);
    if (storedFocus) focusId = storedFocus;
    const storedVariant = window.localStorage.getItem(MECHANICAL_REEL_VARIANT_KEY);
    if (storedVariant) variant = storedVariant;
  } catch {
    // localStorage 不可用时按可见卡片顺序重建
  }
  const seen = new Set<string>();
  const trayIds: string[] = [];
  for (const id of storedTray) {
    if (!visibleSet.has(id) || seen.has(id) || trayIds.length >= MECHANICAL_TRAY_CAPACITY) {
      continue;
    }
    trayIds.push(id);
    seen.add(id);
  }
  const queueIds: string[] = [];
  for (const id of [...storedQueue, ...visibleIds]) {
    if (!visibleSet.has(id) || seen.has(id)) continue;
    queueIds.push(id);
    seen.add(id);
  }
  return {
    variant,
    trayIds,
    queueIds,
    focusId: focusId && visibleSet.has(focusId) ? focusId : (queueIds[0] ?? null),
  };
}

const REASON_LABEL: Record<LayoutHistoryReason, string> = {
  manual_drag: "手动拖拽前",
  manual_resize: "调整尺寸前",
  compact_bento: "重置布局前",
  theme_switch: "切换主题前",
  add_starter: "补齐引导卡片前",
  card_change: "卡片增删/显隐前",
  before_restore: "恢复布局前",
  manual_save: "手动保存快照",
};

export interface LayoutHistoryThemeMeta {
  id: string;
  name?: string;
  /** 主题工作区布局 ID（如 builtin.mechanical-reel） */
  layoutId?: string;
}

export interface RecordSnapshotInput {
  history: LayoutHistoryEntry[];
  beforeCards: CardInstance[];
  afterCards: CardInstance[];
  reason: LayoutHistoryReason;
  viewport: { width: number; height: number };
  theme?: LayoutHistoryThemeMeta;
  workspaceLayout?: LayoutHistoryWorkspaceSnapshot;
  nowMs?: number;
  lastManualSessionAtMs?: number | null;
}

export interface RecordSnapshotOutput {
  history: LayoutHistoryEntry[];
  recorded: boolean;
  entry: LayoutHistoryEntry | null;
  nextManualSessionAtMs: number | null;
}

type OrganizerDetails = NonNullable<LayoutHistoryCardSnapshot["organizer"]>;

// 只提取影响显示的字段。不要把系统图标显隐、打开方式等其他插件配置带入历史。
export function readOrganizerDetails(
  cfg: Record<string, unknown> | OrganizerDetails | undefined,
  tileSize?: CardInstance["tileSize"],
): OrganizerDetails {
  return {
    organizerMode: cfg?.organizerMode === "custom" || cfg?.organizerMode === "orbit" ? cfg.organizerMode : "auto",
    orbitStyle: readOrbitStyle(cfg?.orbitStyle),
    orbitBackground: readWallpaper(cfg?.orbitBackground, true),
    organizerLayout: cfg?.organizerLayout == null ? undefined : readOrganizerLayout(cfg.organizerLayout),
    tileView: cfg?.tileView === "grid" ? "grid" : "flow",
    tileSize: clampOrganizerTileSize(tileSize),
  };
}

function organizerDetails(card: Pick<CardInstance, "pluginTypeId" | "pluginConfig" | "tileSize">) {
  return card.pluginTypeId === "desktop-organizer"
    ? readOrganizerDetails(card.pluginConfig, card.tileSize)
    : undefined;
}

/** 生成布局指纹，用于快速判重 */
export function buildLayoutSignature(
  cards: ReadonlyArray<
    Pick<
      CardInstance,
      "id" | "hidden" | "collapsed" | "desktopLayout" | "pluginTypeId" | "pluginConfig" | "tileSize"
    >
  >,
): string {
  return [...cards]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map(
      (c) =>
        `${c.id}:${c.hidden ? 1 : 0}:${c.collapsed ? 1 : 0}:${c.desktopLayout.page ?? 0}:${c.desktopLayout.canvasY ?? "legacy"}:${Math.round(c.desktopLayout.xPct * 1000)}:${Math.round(c.desktopLayout.yPct * 1000)}:${Math.round(c.desktopLayout.width)}:${Math.round(c.desktopLayout.height)}` +
        (JSON.stringify(organizerDetails(c)) ?? ""),
    )
    .join("|");
}

function buildSnapshotSignature(cards: LayoutHistoryCardSnapshot[]): string {
  return [...cards]
    .sort((a, b) => a.cardId.localeCompare(b.cardId))
    .map(
      (c) =>
        `${c.cardId}:${c.hidden ? 1 : 0}:${c.collapsed ? 1 : 0}:${c.desktopLayout.page ?? 0}:${c.desktopLayout.canvasY ?? "legacy"}:${Math.round(c.desktopLayout.xPct * 1000)}:${Math.round(c.desktopLayout.yPct * 1000)}:${Math.round(c.desktopLayout.width)}:${Math.round(c.desktopLayout.height)}` +
        (c.organizer ? JSON.stringify(readOrganizerDetails(c.organizer, c.organizer.tileSize)) : ""),
    )
    .join("|");
}

/** 判断两组卡片布局相比参考视口是否发生了实质性几何或可见性变化 */
export function isLayoutMeaningfullyDifferent(
  beforeCards: CardInstance[],
  afterCards: CardInstance[],
  vp: { width: number; height: number },
): boolean {
  if (beforeCards.length !== afterCards.length) {
    return true;
  }
  const afterMap = new Map(afterCards.map((c) => [c.id, c]));
  const vpW = Math.max(vp.width, 960);
  const vpH = Math.max(vp.height, 640);

  for (const prev of beforeCards) {
    const next = afterMap.get(prev.id);
    if (!next) {
      return true;
    }
    if (JSON.stringify(organizerDetails(prev)) !== JSON.stringify(organizerDetails(next))) return true;
    if (Boolean(prev.hidden) !== Boolean(next.hidden)) {
      return true;
    }
    if (Boolean(prev.collapsed) !== Boolean(next.collapsed)) {
      return true;
    }
    if ((prev.desktopLayout.page ?? 0) !== (next.desktopLayout.page ?? 0)) return true;
    const dx = Math.abs(
      Math.round(prev.desktopLayout.xPct * vpW) -
        Math.round(next.desktopLayout.xPct * vpW),
    );
    const dy = Math.abs(
      Math.round(prev.desktopLayout.canvasY ?? prev.desktopLayout.yPct * vpH) -
        Math.round(next.desktopLayout.canvasY ?? next.desktopLayout.yPct * vpH),
    );
    const dw = Math.abs(prev.desktopLayout.width - next.desktopLayout.width);
    const dh = Math.abs(prev.desktopLayout.height - next.desktopLayout.height);
    if (
      dx >= MIN_PIXEL_CHANGE ||
      dy >= MIN_PIXEL_CHANGE ||
      dw >= MIN_PIXEL_CHANGE ||
      dh >= MIN_PIXEL_CHANGE
    ) {
      return true;
    }
  }
  return false;
}

/**
 * 判断一次手动拖拽/缩放是否属于「微调」（含无变化），微调不写入布局历史：
 * - 卡片集合、显隐/折叠状态与整理卡配置均未变化；
 * - 仅 1 张卡片发生几何变化（未挤动其他卡片）；
 * - 未跨页，位移每轴 ≤ 2 个节距，宽高每边变化 ≤ 1 个节距。
 */
export function isMicroManualAdjustment(
  beforeCards: CardInstance[],
  afterCards: CardInstance[],
  vp: { width: number; height: number },
): boolean {
  if (beforeCards.length !== afterCards.length) {
    return false;
  }
  const afterMap = new Map(afterCards.map((c) => [c.id, c]));
  const vpW = Math.max(vp.width, 960);
  const vpH = Math.max(vp.height, 640);
  let changedCount = 0;
  for (const prev of beforeCards) {
    const next = afterMap.get(prev.id);
    if (!next) {
      return false;
    }
    if (
      Boolean(prev.hidden) !== Boolean(next.hidden) ||
      Boolean(prev.collapsed) !== Boolean(next.collapsed)
    ) {
      return false;
    }
    if (JSON.stringify(organizerDetails(prev)) !== JSON.stringify(organizerDetails(next))) {
      return false;
    }
    if ((prev.desktopLayout.page ?? 0) !== (next.desktopLayout.page ?? 0)) {
      return false;
    }
    const dx = Math.abs(
      Math.round(prev.desktopLayout.xPct * vpW) -
        Math.round(next.desktopLayout.xPct * vpW),
    );
    const dy = Math.abs(
      Math.round(prev.desktopLayout.canvasY ?? prev.desktopLayout.yPct * vpH) -
        Math.round(next.desktopLayout.canvasY ?? next.desktopLayout.yPct * vpH),
    );
    const dw = Math.abs(prev.desktopLayout.width - next.desktopLayout.width);
    const dh = Math.abs(prev.desktopLayout.height - next.desktopLayout.height);
    if (dx === 0 && dy === 0 && dw === 0 && dh === 0) {
      continue;
    }
    changedCount += 1;
    if (changedCount > 1) {
      return false;
    }
    if (dx > MICRO_MOVE_PX || dy > MICRO_MOVE_PX || dw > MICRO_RESIZE_PX || dh > MICRO_RESIZE_PX) {
      return false;
    }
  }
  return true;
}

/** 比较两条快照的显示内容是否一致（忽略 id、时间与来源原因） */
export function isSameSnapshotContent(
  a: LayoutHistoryEntry,
  b: LayoutHistoryEntry,
): boolean {
  return (
    a.themeId === b.themeId &&
    a.themeLayoutId === b.themeLayoutId &&
    Math.round(a.viewport?.width ?? 0) === Math.round(b.viewport?.width ?? 0) &&
    Math.round(a.viewport?.height ?? 0) === Math.round(b.viewport?.height ?? 0) &&
    Math.round((a.paneLeftPct ?? 0) * 10000) === Math.round((b.paneLeftPct ?? 0) * 10000) &&
    (a.pageCount ?? 1) === (b.pageCount ?? 1) &&
    JSON.stringify(a.mechanicalReel ?? null) === JSON.stringify(b.mechanicalReel ?? null) &&
    JSON.stringify(a.workspaceLayout ?? null) === JSON.stringify(b.workspaceLayout ?? null) &&
    buildSnapshotSignature(a.cards) === buildSnapshotSignature(b.cards)
  );
}

/**
 * 读取桌面布局元信息（左栏宽度、显式页数）。
 *
 * 注意：桌面窗口与设置窗口是两个独立 webview，模块级变量不共享，
 * 所以这里只从两边都能读到的 localStorage 推导，避免快照丢了分页信息。
 */
function readLayoutMeta(viewportWidth: number) {
  let leftWidth = 0;
  let explicitPages = 1;
  try {
    const rawLeft = Number(window.localStorage.getItem("td_desktop_left_width") ?? 0);
    const rawPages = Number(window.localStorage.getItem("td_desktop_pages") ?? 1);
    leftWidth = Number.isFinite(rawLeft) && rawLeft > 0 ? rawLeft : 0;
    explicitPages = Number.isFinite(rawPages) && rawPages >= 1 ? Math.floor(rawPages) : 1;
  } catch {
    // 隐私模式等场景读不到 localStorage 时按单页处理
  }
  return {
    leftWidth: Math.min(leftWidth, viewportWidth * 0.6),
    explicitPages,
  };
}

/** 只提取布局字段，不包含条目内容和凭据。 */
export function createLayoutSnapshotEntry(
  cards: CardInstance[],
  reason: LayoutHistoryReason,
  viewport: { width: number; height: number },
  nowMs = Date.now(),
  theme?: LayoutHistoryThemeMeta,
  workspaceLayout?: LayoutHistoryWorkspaceSnapshot,
): LayoutHistoryEntry {
  const iso = new Date(nowMs).toISOString();
  const vpWidth = Math.max(Math.round(viewport.width), 1);
  const { leftWidth, explicitPages } = readLayoutMeta(vpWidth);
  const pageW = Math.max(240, vpWidth - leftWidth);
  // 页数 = max(显式页数, 卡片实际落在的最远页 + 1)
  const maxPageIndex = cards.reduce((max, card) => {
    const left = card.desktopLayout.xPct * vpWidth;
    const index = card.desktopLayout.page ?? (left < leftWidth ? 0 : Math.max(0, Math.floor((left - leftWidth) / pageW)));
    return Math.max(max, index);
  }, 0);
  const meta = {
    paneLeftPct: vpWidth > 0 ? leftWidth / vpWidth : 0,
    pageCount: Math.max(explicitPages, maxPageIndex + 1, 1),
  };
  const mechanicalReel = readMechanicalReelSnapshot(cards, theme);
  return {
    id: `lh-${nowMs}-${Math.random().toString(36).slice(2, 6)}`,
    createdAt: iso,
    updatedAt: iso,
    reason,
    label: REASON_LABEL[reason],
    ...(theme?.id ? { themeId: theme.id, themeName: theme.name } : {}),
    ...(theme?.layoutId ? { themeLayoutId: theme.layoutId } : {}),
    ...(mechanicalReel ? { mechanicalReel } : {}),
    ...(workspaceLayout ? { workspaceLayout } : {}),
    viewport: {
      width: Math.max(Math.round(viewport.width), 1),
      height: Math.max(Math.round(viewport.height), 1),
    },
    paneLeftPct: meta.paneLeftPct,
    pageCount: meta.pageCount,
    layoutVersion: LAYOUT_HISTORY_LAYOUT_VERSION,
    cards: cards.map((card) => ({
      cardId: card.id,
      title: card.title,
      kind: card.kind,
      pluginTypeId: card.pluginTypeId,
      organizer: organizerDetails(card),
      hidden: Boolean(card.hidden),
      collapsed: Boolean(card.collapsed),
      drawerOrder: card.drawerOrder,
      desktopLayout: { ...card.desktopLayout },
    })),
  };
}

/** 保持收藏记录尽量不被滚动裁剪的同时限制历史总数 */
export function trimLayoutHistory(
  entries: LayoutHistoryEntry[],
  limit = MAX_LAYOUT_HISTORY,
): LayoutHistoryEntry[] {
  if (entries.length <= limit) {
    return entries;
  }
  const pinned = entries.filter((e) => e.pinned);
  const unpinned = entries.filter((e) => !e.pinned);
  const keepUnpinnedCount = Math.max(0, limit - pinned.length);
  const keptIds = new Set([
    ...pinned.slice(0, limit).map((e) => e.id),
    ...unpinned.slice(0, keepUnpinnedCount).map((e) => e.id),
  ]);
  return entries.filter((e) => keptIds.has(e.id));
}

/**
 * 尝试向历史栈写入一条布局快照，内置防刷屏机制：
 * 1. 手动拖拽/缩放的微调（小范围位移/缩放）不记录；
 * 2. manual_drag / manual_resize 在合并窗口内连续调整仅延续同一会话，不生成碎片记录；
 * 3. 与「同主题 + 同视口」最近一条快照内容完全相同时不重复写入；
 * 4. 没有新记录时返回原 history 引用，避免调用方误触发写盘。
 */
export function appendLayoutHistorySnapshot({
  history,
  beforeCards,
  afterCards,
  reason,
  viewport,
  theme,
  workspaceLayout,
  nowMs = Date.now(),
  lastManualSessionAtMs = null,
}: RecordSnapshotInput): RecordSnapshotOutput {
  if (beforeCards.length === 0 && reason !== "manual_save") {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: lastManualSessionAtMs,
    };
  }

  const isManual = reason === "manual_drag" || reason === "manual_resize";
  const vpW = Math.max(Math.round(viewport.width), 1);
  const vpH = Math.max(Math.round(viewport.height), 1);
  const canMergeManualSession =
    isManual &&
    lastManualSessionAtMs !== null &&
    nowMs - lastManualSessionAtMs < MANUAL_MERGE_WINDOW_MS &&
    history.length > 0 &&
    (history[0].reason === "manual_drag" || history[0].reason === "manual_resize") &&
    history[0].themeId === theme?.id &&
    history[0].viewport?.width === vpW &&
    history[0].viewport?.height === vpH;

  if (isManual) {
    // 微调不新增记录；若正处于调整会话内，仅续期会话时间窗
    if (isMicroManualAdjustment(beforeCards, afterCards, viewport)) {
      return {
        history,
        recorded: false,
        entry: null,
        nextManualSessionAtMs: canMergeManualSession ? nowMs : lastManualSessionAtMs,
      };
    }
  } else if (
    reason !== "manual_save" &&
    reason !== "theme_switch" &&
    !isLayoutMeaningfullyDifferent(beforeCards, afterCards, viewport)
  ) {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: lastManualSessionAtMs,
    };
  }

  // 连续手拖/缩放合并窗口：窗口内连续调整保留进入会话前的旧快照，不刷新 updatedAt、不写盘
  if (canMergeManualSession) {
    return {
      history,
      recorded: false,
      entry: null,
      nextManualSessionAtMs: nowMs,
    };
  }

  const candidate = createLayoutSnapshotEntry(
    beforeCards,
    reason,
    viewport,
    nowMs,
    theme,
    workspaceLayout,
  );
  if (reason !== "manual_save") {
    const latestSameScope = history.find(
      (entry) =>
        entry.themeId === candidate.themeId &&
        (entry.layoutVersion ?? 1) >= LAYOUT_HISTORY_LAYOUT_VERSION &&
        entry.viewport?.width === candidate.viewport.width &&
        entry.viewport?.height === candidate.viewport.height,
    );
    if (latestSameScope && isSameSnapshotContent(latestSameScope, candidate)) {
      return {
        history,
        recorded: false,
        entry: null,
        nextManualSessionAtMs: isManual ? nowMs : lastManualSessionAtMs,
      };
    }
  }

  const nextHistory = trimLayoutHistory([candidate, ...history]);
  return {
    history: nextHistory,
    recorded: true,
    entry: candidate,
    nextManualSessionAtMs: isManual ? nowMs : null,
  };
}

/**
 * 查找指定主题 + 分辨率最近一次布局快照。
 * 主题切换时优先恢复该主题自己的历史构图，而不是每次重新套用推荐布局。
 */
export function findLatestSnapshotForThemeViewport(
  history: readonly LayoutHistoryEntry[],
  themeId: string,
  viewport: { width: number; height: number },
): LayoutHistoryEntry | null {
  if (!themeId || history.length === 0) {
    return null;
  }
  const vpW = Math.max(Math.round(viewport.width), 1);
  const vpH = Math.max(Math.round(viewport.height), 1);

  const exact = history.find(
    (entry) =>
      entry.themeId === themeId &&
      (entry.layoutVersion ?? 1) >= LAYOUT_HISTORY_LAYOUT_VERSION &&
      entry.viewport?.width === vpW &&
      entry.viewport?.height === vpH,
  );
  if (exact) {
    return exact;
  }

  return (
    history.find(
      (entry) =>
        entry.themeId === themeId &&
        (entry.layoutVersion ?? 1) >= LAYOUT_HISTORY_LAYOUT_VERSION &&
        entry.viewport &&
        Math.abs(entry.viewport.width - vpW) <= 16 &&
        Math.abs(entry.viewport.height - vpH) <= 16,
    ) ?? null
  );
}

/**
 * 将布局快照还原到当前卡片列表中：
 * - 还原几何坐标、尺寸、隐藏/折叠状态和快捷整理布局，保留卡片业务数据。
 * - 快照之后新建的卡片保留在原位；若与已还原卡片冲突，则自动避让到不重叠空位。
 */
export function restoreCardsFromLayoutSnapshot(
  currentCards: CardInstance[],
  snapshot: LayoutHistoryEntry,
): {
  nextCards: CardInstance[];
  restoredCount: number;
  skippedDeletedCount: number;
} {
  const snapMap = new Map(snapshot.cards.map((s) => [s.cardId, s]));
  const currentIdSet = new Set(currentCards.map((c) => c.id));
  const skippedDeletedCount = snapshot.cards.filter(
    (s) => !currentIdSet.has(s.cardId),
  ).length;

  let restoredCount = 0;
  const restoredVisible: CardInstance[] = [];
  const vp = snapshot.viewport ?? { width: 1920, height: 1080 };

  const provisionallyRestored = currentCards.map((card) => {
    const snap = snapMap.get(card.id);
    if (!snap) {
      return card;
    }
    restoredCount += 1;
    const migrated = card.desktopLayout.page !== undefined && snap.desktopLayout.page === undefined
      ? migrateLegacyRect(snap.desktopLayout, vp, (snapshot.paneLeftPct ?? 0) * vp.width)
      : snap.desktopLayout;
    const nextCard: CardInstance = {
      ...card,
      hidden: snap.hidden,
      collapsed: snap.collapsed,
      drawerOrder: snap.drawerOrder,
      desktopLayout: { ...(migrated ?? snap.desktopLayout) },
    };
    if (card.pluginTypeId === "desktop-organizer" && snap.pluginTypeId === card.pluginTypeId && snap.organizer) {
      const { tileSize, ...config } = readOrganizerDetails(snap.organizer, snap.organizer.tileSize);
      nextCard.pluginConfig = { ...card.pluginConfig, ...config };
      nextCard.tileSize = tileSize;
    }
    if (!nextCard.hidden) {
      restoredVisible.push(nextCard);
    }
    return nextCard;
  });

  // 快照之后新增的可见卡片，如果和恢复出来的卡片发生重叠，则挪到空位
  const placedVisible: CardInstance[] = [...restoredVisible];
  let couldNotPlace = false;
  const nextCards = provisionallyRestored.map((card) => {
    if (card.hidden || snapMap.has(card.id)) {
      return card;
    }
    const collides = placedVisible.some((other) =>
      desktopRectsOverlap(card.desktopLayout, other.desktopLayout, vp),
    );
    const smartSlot = collides && card.desktopLayout.page !== undefined
      ? placeWithVerticalExpansion(vp, placedVisible.filter((other) => (other.desktopLayout.page ?? 0) === card.desktopLayout.page).map((other) => ({ x: other.desktopLayout.xPct * vp.width, y: other.desktopLayout.canvasY ?? other.desktopLayout.yPct * vp.height, width: other.desktopLayout.width, height: other.desktopLayout.height })), { width: card.desktopLayout.width, height: card.desktopLayout.height })
      : null;
    if (collides && card.desktopLayout.page !== undefined && !smartSlot) {
      couldNotPlace = true;
      return card;
    }
    const resolved = !collides
      ? card
      : smartSlot
        ? { ...card, desktopLayout: { ...card.desktopLayout, xPct: smartSlot.slot.x / vp.width, yPct: smartSlot.slot.y / vp.height, canvasY: smartSlot.slot.y, width: smartSlot.slot.width, height: smartSlot.slot.height } }
      : {
          ...card,
          desktopLayout: findEmptyDesktopSlot(
            placedVisible,
            {
              width: card.desktopLayout.width,
              height: card.desktopLayout.height,
            },
            vp,
          ),
        };
    placedVisible.push(resolved);
    return resolved;
  });

  return {
    nextCards: couldNotPlace ? currentCards : nextCards,
    restoredCount: couldNotPlace ? 0 : restoredCount,
    skippedDeletedCount,
  };
}
