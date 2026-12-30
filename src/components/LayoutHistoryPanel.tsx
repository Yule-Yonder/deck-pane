// 设置中心「主题与外观」桌面布局记录面板：左侧历史记录列表（支持收藏/恢复/删除）+ 右侧按屏幕比例渲染的布局微缩图预览
import { useEffect, useMemo, useRef, useState } from "react";
import { isCustomWorkspaceSnapshot } from "../shared/customWorkspaceSnapshot";
import { isOrbitScene, ORBIT_SCENES, ORBIT_STYLES } from "../shared/organizerLayout";
import { readOrganizerDetails } from "../shared/layoutHistory";
import { CustomWorkspaceSnapshotPreview } from "./CustomWorkspaceSnapshotPreview";
import type {
  CardInstance,
  LayoutHistoryCardSnapshot,
  LayoutHistoryEntry,
} from "../shared/types";

interface Props {
  history: LayoutHistoryEntry[];
  cards: CardInstance[];
  /** 当前激活主题的工作区布局 ID（用于识别旧快照是否应以卡栈形态预览） */
  activeLayoutId?: string;
  onRestoreSnapshot: (entry: LayoutHistoryEntry) => void;
  onSaveManualSnapshot: () => void;
  onDeleteSnapshot: (id: string) => void;
  onTogglePinSnapshot: (id: string) => void;
  onClearUnpinned: () => void;
}

interface MechanicalPreviewModel {
  trayIds: string[];
  queueIds: string[];
  focusId: string | null;
}

const MECHANICAL_TRAY_PRIORITY = ["desktop-organizer", "todo-list", "quick-commands"];

function isMechanicalSnapshot(entry: LayoutHistoryEntry, activeLayoutId?: string): boolean {
  if (entry.mechanicalReel) return true;
  if (entry.themeLayoutId === "builtin.mechanical-reel") return true;
  if (entry.themeId === "mechanical-reel") return true;
  return activeLayoutId === "builtin.mechanical-reel" && !entry.themeId;
}

/** 解析机械卡栈预览数据：优先使用快照里保存的左右分区；旧快照按卡片顺序/优先级近似还原 */
function resolveMechanicalPreview(
  entry: LayoutHistoryEntry,
  activeLayoutId?: string,
): MechanicalPreviewModel | null {
  if (!isMechanicalSnapshot(entry, activeLayoutId)) return null;
  const visibleIds = entry.cards.filter((card) => !card.hidden).map((card) => card.cardId);
  const visibleSet = new Set(visibleIds);
  const stored = entry.mechanicalReel;
  const trayIds: string[] = [];
  const queueIds: string[] = [];
  const seen = new Set<string>();
  if (stored) {
    for (const id of stored.trayIds) {
      if (!visibleSet.has(id) || seen.has(id) || trayIds.length >= 3) continue;
      trayIds.push(id);
      seen.add(id);
    }
    for (const id of stored.queueIds) {
      if (!visibleSet.has(id) || seen.has(id)) continue;
      queueIds.push(id);
      seen.add(id);
    }
    for (const id of visibleIds) {
      if (seen.has(id) || trayIds.includes(id)) continue;
      queueIds.push(id);
      seen.add(id);
    }
    const focusId =
      stored.focusId && visibleSet.has(stored.focusId)
        ? stored.focusId
        : (queueIds[0] ?? null);
    return { trayIds, queueIds, focusId };
  }
  const byId = new Map(entry.cards.map((card) => [card.cardId, card]));
  for (const kind of MECHANICAL_TRAY_PRIORITY) {
    if (trayIds.length >= 3) break;
    const hit = visibleIds.find((id) => {
      const card = byId.get(id);
      return card && (card.pluginTypeId ?? card.kind) === kind && !seen.has(id);
    });
    if (hit) {
      trayIds.push(hit);
      seen.add(hit);
    }
  }
  for (const id of visibleIds) {
    if (trayIds.length >= 3) break;
    if (seen.has(id)) continue;
    trayIds.push(id);
    seen.add(id);
  }
  for (const id of visibleIds) {
    if (seen.has(id)) continue;
    queueIds.push(id);
    seen.add(id);
  }
  return { trayIds, queueIds, focusId: queueIds[0] ?? null };
}

function MechanicalReelPreview({
  model,
  cardsById,
  currentCardIds,
}: {
  model: MechanicalPreviewModel;
  cardsById: Map<string, LayoutHistoryCardSnapshot>;
  currentCardIds: Set<string>;
}) {
  const focusId = model.focusId;
  const orderedQueue = focusId
    ? [focusId, ...model.queueIds.filter((id) => id !== focusId)]
    : [...model.queueIds];
  const [frontId, ...restQueue] = orderedQueue;
  const behindIds = restQueue.slice(0, 2);
  const titleOf = (id: string) => cardsById.get(id)?.title ?? "已删除卡片";
  const deletedOf = (id: string) => !currentCardIds.has(id);
  return (
    <div
      data-testid="layout-history-cardstack-minimap"
      data-preview-kind="cardstack"
      className="absolute inset-0 flex items-center justify-between gap-2 bg-gradient-to-br from-slate-100 via-sky-50 to-slate-200 p-3"
    >
      {/* 左侧托架：3 个卡位 */}
      <div className="flex h-full w-[36%] flex-col justify-center gap-1.5">
        {[0, 1, 2].map((slot) => {
          const id = model.trayIds[slot];
          if (!id) {
            return (
              <div
                key={`empty-${slot}`}
                className="h-[22%] rounded-md border border-dashed border-slate-300/80 bg-slate-100/70"
              />
            );
          }
          const deleted = deletedOf(id);
          const title = titleOf(id);
          return (
            <div
              key={id}
              title={title}
              style={{ transform: `rotate(${[-4, 2, -2][slot]}deg)` }}
              className={`flex h-[22%] items-center overflow-hidden rounded-md border px-1.5 py-0.5 text-[0.5rem] font-medium shadow-sm ${
                deleted
                  ? "border-dashed border-amber-400 bg-amber-50 text-amber-700"
                  : "border-amber-200/80 td-input-surface text-slate-700"
              }`}
            >
              <span className="truncate">{title}</span>
            </div>
          );
        })}
      </div>
      {/* 横杆 */}
      <div className="flex h-full min-w-0 flex-1 items-center">
        <div className="h-[3px] w-full rounded-full bg-gradient-to-r from-slate-300 via-slate-400 to-slate-300" />
      </div>
      {/* 右侧卡栈 */}
      <div className="relative flex h-full w-[34%] items-center justify-center">
        {orderedQueue.length === 0 ? (
          <span className="text-[0.5rem] text-slate-400">右侧卡栈为空</span>
        ) : (
          <div className="relative h-[74%] w-[84%]">
            {behindIds.map((id, index) => {
              const deleted = deletedOf(id);
              const title = titleOf(id);
              return (
                <div
                  key={id}
                  title={title}
                  className={`absolute left-1/2 w-[88%] -translate-x-1/2 overflow-hidden rounded-md border px-1.5 py-0.5 text-[0.45rem] ${
                    index === 0 ? "top-[57%] opacity-70" : "top-[3%] opacity-55"
                  } ${
                    deleted
                      ? "border-dashed border-amber-400 bg-amber-50 text-amber-700"
                      : "border-amber-200/70 td-surface-item text-slate-500"
                  }`}
                >
                  <span className="block truncate">{title}</span>
                </div>
              );
            })}
            {frontId && (
              <div
                data-testid="layout-history-cardstack-focus"
                title={titleOf(frontId)}
                className={`absolute left-1/2 top-1/2 z-10 w-[92%] -translate-x-1/2 -translate-y-1/2 rounded-lg border px-2 py-2 shadow-sm ${
                  deletedOf(frontId)
                    ? "border-dashed border-amber-400 bg-amber-50 text-amber-700"
                    : "border-amber-300/90 td-input-surface text-slate-700"
                }`}
              >
                <div className="truncate text-[0.5rem] font-semibold">{titleOf(frontId)}</div>
                <div className="mt-0.5 text-[0.4375rem] text-slate-400">焦点卡</div>
              </div>
            )}
          </div>
        )}
        {orderedQueue.length > 3 && (
          <span className="absolute bottom-0.5 right-0.5 rounded-full bg-slate-700/70 px-1.5 py-[1px] text-[0.4375rem] text-white">
            +{orderedQueue.length - 3} 张
          </span>
        )}
      </div>
    </div>
  );
}

/** 将 ISO 时间格式化为紧凑本地月日时分秒 */
/** 快照卡片落在第几页（旧快照没有 paneLeftPct 时全部视为第 0 页） */
function pageOfSnapshotCard(
  entry: LayoutHistoryEntry,
  card: { desktopLayout: { xPct: number; page?: number } },
): number {
  if (card.desktopLayout.page !== undefined) return card.desktopLayout.page;
  const paneLeftPct = entry.paneLeftPct ?? 0;
  const pageW = Math.max(0.2, 1 - paneLeftPct);
  const left = card.desktopLayout.xPct;
  return left < paneLeftPct ? 0 : Math.max(0, Math.floor((left - paneLeftPct) / pageW));
}

/** 快照卡片在所在页内的横向占比 */
function inPageXOfSnapshotCard(
  entry: LayoutHistoryEntry,
  card: { desktopLayout: { xPct: number; page?: number } },
): number {
  if (card.desktopLayout.page !== undefined) return card.desktopLayout.xPct;
  const paneLeftPct = entry.paneLeftPct ?? 0;
  const pageW = Math.max(0.2, 1 - paneLeftPct);
  const left = card.desktopLayout.xPct;
  return left < paneLeftPct ? left : left - pageOfSnapshotCard(entry, card) * pageW;
}

function formatSnapshotTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return iso;
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 桌面布局历史记录：左侧列表 + 右侧比例微缩图预览
 */
export function LayoutHistoryPanel({
  history,
  cards,
  activeLayoutId,
  onRestoreSnapshot,
  onSaveManualSnapshot,
  onDeleteSnapshot,
  onTogglePinSnapshot,
  onClearUnpinned,
}: Props) {
  // 缩略图当前预览页（多页时只画一页，配页码点与页带）
  const [thumbPage, setThumbPage] = useState(0);
  const [selectedId, setSelectedId] = useState<string | null>(
    history[0]?.id ?? null,
  );
  const previousFirstIdRef = useRef<string | null>(history[0]?.id ?? null);

  useEffect(() => {
    const previousFirst = previousFirstIdRef.current;
    const nextFirst = history[0]?.id ?? null;
    previousFirstIdRef.current = nextFirst;
    if (!nextFirst) {
      setSelectedId(null);
      return;
    }
    // 新增记录（手动保存/自动备份）插到栈顶时，若之前选中的是旧栈顶或已失效，则跟随选中最新记录
    if (
      selectedId === null ||
      selectedId === previousFirst ||
      !history.some((item) => item.id === selectedId)
    ) {
      setSelectedId(nextFirst);
    }
  }, [history, selectedId]);

  const selectedEntry = useMemo(
    () => history.find((item) => item.id === selectedId) ?? history[0] ?? null,
    [history, selectedId],
  );

  const currentCardIds = useMemo(
    () => new Set(cards.map((c) => c.id)),
    [cards],
  );

  const mechanicalPreview = selectedEntry
    ? resolveMechanicalPreview(selectedEntry, activeLayoutId)
    : null;
  const customWorkspacePreview = selectedEntry && !mechanicalPreview
    ? isCustomWorkspaceSnapshot(selectedEntry)
    : false;
  const snapshotCardsById = useMemo(
    () => new Map((selectedEntry?.cards ?? []).map((card) => [card.cardId, card])),
    [selectedEntry],
  );

  const unpinnedCount = history.filter((e) => !e.pinned).length;

  return (
    <div
      data-testid="layout-history-panel"
      className="rounded-2xl border border-slate-200 bg-slate-50/60 p-4 space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-xs font-semibold text-slate-900">
              桌面布局记录
            </h3>
            <span className="px-1.5 py-0.5 rounded-full bg-slate-200 text-slate-700 text-[0.625rem] font-mono">
              {history.length}/20
            </span>
          </div>
          <p className="text-[0.6875rem] text-slate-500 mt-0.5">
            拖动、缩放或重排卡片前自动备份。恢复时同时还原桌面快捷整理的分区和图标顺序，保留文件和卡片内容。
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onSaveManualSnapshot}
            className="px-2.5 py-1 rounded-lg bg-blue-600 text-white text-[0.6875rem] font-medium hover:bg-blue-700 transition"
          >
            保存当前布局
          </button>
          <button
            type="button"
            disabled={unpinnedCount === 0}
            onClick={onClearUnpinned}
            className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-600 text-[0.6875rem] hover:bg-slate-100 disabled:opacity-45 disabled:cursor-not-allowed transition"
          >
            清空未收藏
          </button>
        </div>
      </div>

      {history.length === 0 ? (
        <div className="py-8 text-center rounded-xl border border-dashed border-slate-200 bg-white text-[0.6875rem] text-slate-400">
          暂无布局记录。在桌面上拖动卡片、调整大小或切换主题时会自动保留当前主题布局快照，也可点击右上角「保存当前布局」。
        </div>
      ) : (
        <div className="grid grid-cols-12 gap-3 items-stretch">
          {/* 左侧记录列表 */}
          <div
            data-testid="layout-history-list"
            className="col-span-5 space-y-1.5 max-h-64 overflow-y-auto pr-1"
          >
            {history.map((entry) => {
              const selected = entry.id === selectedEntry?.id;
              const visibleCount = entry.cards.filter((c) => !c.hidden).length;
              return (
                <div
                  key={entry.id}
                  data-testid={`layout-history-item-${entry.id}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => setSelectedId(entry.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedId(entry.id);
                    }
                  }}
                  className={`rounded-xl border p-2.5 cursor-pointer transition space-y-1.5 ${
                    selected
                      ? "border-blue-600 bg-white ring-2 ring-blue-100"
                      : "border-slate-200 bg-white hover:border-blue-300"
                  }`}
                >
                  <div className="flex items-center justify-between gap-1.5">
                    <span className="font-semibold text-[0.6875rem] text-slate-800 truncate">
                      {entry.label}
                    </span>
                    <button
                      type="button"
                      title={entry.pinned ? "取消收藏" : "收藏保留（不被滚动清理）"}
                      aria-label={entry.pinned ? "取消收藏记录" : "收藏记录"}
                      onClick={(e) => {
                        e.stopPropagation();
                        onTogglePinSnapshot(entry.id);
                      }}
                      className={`text-xs leading-none px-1 rounded ${
                        entry.pinned
                          ? "text-amber-500"
                          : "text-slate-300 hover:text-amber-400"
                      }`}
                    >
                      {entry.pinned ? "★" : "☆"}
                    </button>
                  </div>

                  <div className="flex items-center justify-between gap-1 text-[0.625rem] text-slate-500 font-mono">
                    <span className="truncate">
                      {entry.themeName || entry.themeId
                        ? `${entry.themeName || entry.themeId} · ${entry.viewport.width}×${entry.viewport.height}`
                        : `${formatSnapshotTime(entry.updatedAt || entry.createdAt)}`}
                    </span>
                    <span className="shrink-0">{visibleCount} 卡</span>
                  </div>
                  {(entry.themeName || entry.themeId) && (
                    <div className="text-[0.5625rem] text-slate-400 font-mono">
                      {formatSnapshotTime(entry.updatedAt || entry.createdAt)}
                    </div>
                  )}

                  <div className="flex items-center justify-end gap-1.5 pt-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRestoreSnapshot(entry);
                      }}
                      className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700 hover:bg-blue-100 text-[0.625rem] font-medium"
                    >
                      恢复
                    </button>
                    <button
                      type="button"
                      aria-label={`删除布局记录 ${entry.label}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteSnapshot(entry.id);
                      }}
                      className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-600 hover:bg-rose-100 text-[0.625rem]"
                    >
                      删除
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* 右侧布局微缩图预览 */}
          <div
            data-testid="layout-history-preview"
            className="col-span-7 rounded-xl border border-slate-200 bg-white p-3 flex flex-col justify-between gap-2.5"
          >
            {selectedEntry ? (
              <>
                <div className="flex items-center justify-between gap-2 text-[0.6875rem]">
                  <div className="font-semibold text-slate-800 truncate">
                    {selectedEntry.label}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {(selectedEntry.themeName || selectedEntry.themeId) && (
                      <span className="px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600 text-[0.625rem]">
                        {selectedEntry.themeName || selectedEntry.themeId}
                      </span>
                    )}
                    <span className="text-[0.625rem] font-mono text-slate-400">
                      {selectedEntry.viewport.width}×{selectedEntry.viewport.height}
                    </span>
                  </div>
                </div>

                {/* 比例微缩桌面画布 */}
                <div
                  data-testid="layout-history-minimap"
                  style={{
                    aspectRatio: `${selectedEntry.viewport.width} / ${selectedEntry.viewport.height}`,
                  }}
                  className={`relative w-full overflow-hidden rounded-lg shadow-inner ${
                    mechanicalPreview || customWorkspacePreview
                      ? "border border-slate-300/70 bg-gradient-to-br from-slate-100 via-sky-50 to-slate-200"
                      : "border border-slate-700/40 bg-gradient-to-br from-slate-800 via-slate-900 to-sky-950"
                  }`}
                >
                  {mechanicalPreview ? (
                    <>
                      <span className="absolute right-1.5 top-1.5 z-20 rounded-full bg-slate-800/65 px-1.5 py-[1px] text-[0.5625rem] text-sky-50">
                        机械卡栈布局
                      </span>
                      <MechanicalReelPreview
                        model={mechanicalPreview}
                        cardsById={snapshotCardsById}
                        currentCardIds={currentCardIds}
                      />
                    </>
                  ) : customWorkspacePreview ? (
                    <CustomWorkspaceSnapshotPreview
                      entry={selectedEntry}
                      currentCardIds={currentCardIds}
                    />
                  ) : (
                    <>
                      <span className="absolute right-1.5 top-1.5 z-10 rounded-full bg-slate-900/70 px-1.5 py-[1px] text-[0.5625rem] text-slate-200">
                        第 {(selectedEntry.pageCount ?? 1) > 1 ? thumbPage + 1 : 1} / {selectedEntry.pageCount ?? 1} 页
                      </span>
                      {selectedEntry.cards
                        .filter((c) => !c.hidden)
                        .filter((c) => pageOfSnapshotCard(selectedEntry, c) === thumbPage)
                        .map((cardSnap) => {
                          const vpW = Math.max(selectedEntry.viewport.width, 960);
                          const vpH = Math.max(selectedEntry.viewport.height, 640);
                          const leftPct = Math.max(
                            0,
                            Math.min(94, inPageXOfSnapshotCard(selectedEntry, cardSnap) * 100),
                          );
                          const topPct = Math.max(
                            0,
                            Math.min(92, cardSnap.desktopLayout.yPct * 100),
                          );
                          const widthPct = Math.max(
                            6,
                            Math.min(
                              100 - leftPct,
                              (cardSnap.desktopLayout.width / vpW) * 100,
                            ),
                          );
                          const rawH = cardSnap.collapsed
                            ? 44
                            : cardSnap.desktopLayout.height;
                          const heightPct = Math.max(
                            4,
                            Math.min(100 - topPct, (rawH / vpH) * 100),
                          );
                          const deleted = !currentCardIds.has(cardSnap.cardId);

                          return (
                            <div
                              key={cardSnap.cardId}
                              title={`${cardSnap.title} (${cardSnap.desktopLayout.width}×${cardSnap.desktopLayout.height})${deleted ? " · 当前已删除" : ""}`}
                              style={{
                                left: `${leftPct}%`,
                                top: `${topPct}%`,
                                width: `${widthPct}%`,
                                height: `${heightPct}%`,
                              }}
                              className={`absolute rounded-[3px] border px-1 py-0.5 flex flex-col justify-between overflow-hidden ${
                                deleted
                                  ? "border-dashed border-amber-300/70 bg-amber-500/20 text-amber-100"
                                  : "border-sky-200/50 bg-sky-100/20 text-white"
                              }`}
                            >
                              <div className="text-[0.5rem] leading-tight font-medium truncate drop-shadow-sm">
                                {cardSnap.title}
                              </div>
                              {cardSnap.collapsed && (
                                <span className="text-[0.4375rem] text-sky-200/80 leading-none">
                                  已折叠
                                </span>
                              )}
                            </div>
                          );
                        })}
                    </>
                  )}
                </div>

                {!mechanicalPreview && !customWorkspacePreview && (selectedEntry.pageCount ?? 1) > 1 && (
                  <div className="flex flex-col gap-1">
                    <div className="flex items-center justify-center gap-1.5">
                      {Array.from({ length: selectedEntry.pageCount ?? 1 }, (_, index) => (
                        <button
                          key={index}
                          type="button"
                          data-testid={`layout-history-dot-${index}`}
                          aria-label={`第 ${index + 1} 页`}
                          onClick={() => setThumbPage(index)}
                          className={`h-1.5 rounded-full transition-[width,background-color] duration-150 ${index === Math.min(thumbPage, (selectedEntry.pageCount ?? 1) - 1) ? "w-4 bg-sky-500" : "w-1.5 bg-slate-300"}`}
                        />
                      ))}
                    </div>
                    <div className="flex gap-1">
                      {Array.from({ length: selectedEntry.pageCount ?? 1 }, (_, index) => {
                        const count = selectedEntry.cards.filter(
                          (c) => !c.hidden && pageOfSnapshotCard(selectedEntry, c) === index,
                        ).length;
                        return (
                          <div
                            key={index}
                            className={`h-2.5 flex-1 rounded-sm ${index === Math.min(thumbPage, (selectedEntry.pageCount ?? 1) - 1) ? "bg-sky-100 ring-1 ring-sky-400" : "bg-slate-100"}`}
                            title={`第 ${index + 1} 页 · ${count} 张卡`}
                          >
                            <div className="h-full rounded-sm bg-slate-400/70" style={{ width: `${Math.min(100, count * 18)}%` }} />
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                {selectedEntry.cards.map((card) => {
                  if (!card.organizer || card.pluginTypeId !== "desktop-organizer") return null;
                  const { organizerMode, organizerLayout: layout, tileView, tileSize, orbitStyle, orbitBackground } =
                    readOrganizerDetails(card.organizer, card.organizer.tileSize);
                  const names = (paths: string[]) => paths.map((p) => p.split(/[\\/]/).pop()).join("、");
                  return (
                    <details key={selectedEntry.id + card.cardId} className="text-xs rounded-lg bg-slate-50 px-3 py-2">
                      <summary className="cursor-pointer font-medium">
                        {card.title} · 布局明细 · {{ custom: "自定义卡片展示 · 卡片平铺", orbit: "自定义卡片展示 · " + ORBIT_STYLES[orbitStyle ?? "ring"], auto: "分类展示" }[organizerMode]}
                      </summary>
                      <div className="mt-2 max-h-44 overflow-auto space-y-2 break-all">
                        <div>{tileView === "grid" ? "方格墙" : "磁贴流"} · 磁贴宽度 {tileSize[tileView]} px
                          {layout && ` · ${layout.areas.length} 个分区 · 未分区已${layout.looseCollapsed ? "收起" : "展开"}`}
                          {layout?.sizes && ` · ${Object.keys(layout.sizes).length} 项自定义尺寸`}
                        </div>
                        {orbitBackground && (
                          <div>3D 整卡背景 · {isOrbitScene(orbitBackground.id) ? ORBIT_SCENES[orbitBackground.id] : "自选图片"} · 不透明度 {orbitBackground.opacity}%</div>
                        )}
                        {layout?.areas.map((area) => (
                          <div key={area.id}>
                            <strong>{area.name}</strong> · {area.paths.length} 项 · 坐标 ({area.x}, {area.y}) · {area.width} × {area.height}
                            {area.wallpaper && ` · 壁纸不透明度 ${area.wallpaper.opacity}%`}
                            <div className="text-slate-500">{names(area.paths)}</div>
                          </div>
                        ))}
                        {!!layout?.loose.length && <div>未分区排序 · {names(layout.loose)}</div>}
                      </div>
                    </details>
                  );
                })}
                <div className="flex items-center justify-between gap-2 pt-0.5">
                  <span className="text-[0.625rem] text-slate-500 truncate">
                    共 {selectedEntry.cards.filter((c) => !c.hidden).length} 张显示卡 ·{" "}
                    {selectedEntry.cards.filter((c) => c.hidden).length} 张隐藏卡
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onDeleteSnapshot(selectedEntry.id)}
                      className="px-2.5 py-1 rounded-lg border border-rose-200 text-rose-600 hover:bg-rose-50 text-[0.6875rem]"
                    >
                      删除此记录
                    </button>
                    <button
                      type="button"
                      onClick={() => onRestoreSnapshot(selectedEntry)}
                      className="px-3 py-1 rounded-lg bg-blue-600 text-white hover:bg-blue-700 text-[0.6875rem] font-medium"
                    >
                      恢复此布局
                    </button>
                  </div>
                </div>
              </>
            ) : null}
          </div>
        </div>
      )}
    </div>
  );
}
