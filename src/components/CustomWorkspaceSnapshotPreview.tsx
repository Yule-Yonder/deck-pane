// 插件接管工作区（非 builtin.*）的通用布局历史缩略预览：
// 展示工作区结构摘要与卡片清单，避免误绘底层经典 Bento 坐标网格。
import { sanitizePreviewColor } from "../shared/customWorkspaceSnapshot";
import type { LayoutHistoryEntry } from "../shared/types";

interface Props {
  entry: LayoutHistoryEntry;
  currentCardIds: Set<string>;
}

const MAX_PREVIEW_CARDS = 9;
const MAX_PREVIEW_SECTIONS = 6;

export function CustomWorkspaceSnapshotPreview({
  entry,
  currentCardIds,
}: Props) {
  const ws = entry.workspaceLayout;
  const summary = ws?.summary;
  const accent = sanitizePreviewColor(summary?.accentColor) ?? "#0f766e";
  const surface = sanitizePreviewColor(summary?.surfaceColor);
  const hasFullConfig = Boolean(ws?.config);
  const visibleCards = entry.cards.filter((card) => !card.hidden);
  const shownCards = visibleCards.slice(0, MAX_PREVIEW_CARDS);
  const extraCardCount = Math.max(0, visibleCards.length - shownCards.length);
  const sectionNames = summary?.sectionNames ?? [];
  const shownSections = sectionNames.slice(0, MAX_PREVIEW_SECTIONS);
  const extraSectionCount = Math.max(0, sectionNames.length - shownSections.length);

  return (
    <div
      data-testid="layout-history-custom-workspace-minimap"
      data-preview-kind="custom-workspace"
      style={{
        background: surface
          ? `linear-gradient(145deg, ${surface}, #f8fafc)`
          : "linear-gradient(145deg, #f1f5f9, #e2e8f0)",
      }}
      className="absolute inset-0 flex flex-col justify-between gap-2 p-3 text-slate-700"
    >
      {/* 顶部标识条 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span
            className="h-2 w-2 shrink-0 rounded-full"
            style={{ backgroundColor: accent }}
          />
          <span className="truncate text-[0.5625rem] font-semibold text-slate-800">
            {entry.themeName || entry.themeId || entry.themeLayoutId || "插件工作区"}
          </span>
          {summary?.modeLabel && (
            <span className="shrink-0 rounded bg-slate-200 px-1 py-[1px] font-mono text-[0.4375rem] text-slate-600">
              {summary.modeLabel}
            </span>
          )}
        </div>
        <span className="shrink-0 rounded-full bg-slate-800 px-1.5 py-[1px] text-[0.5rem] text-slate-50">
          插件工作区布局
        </span>
      </div>

      {/* 中部左右分栏：左侧工作区结构摘要 + 右侧托管卡片清单 */}
      <div className="grid min-h-0 flex-1 grid-cols-12 gap-2">
        <div className="col-span-5 flex min-h-0 flex-col justify-between gap-1.5 rounded-lg border border-slate-300 bg-white p-2 shadow-sm">
          <div className="space-y-1">
            <div className="flex items-center justify-between gap-1">
              <span className="text-[0.475rem] font-semibold text-slate-600">
                工作区分区
              </span>
              {typeof summary?.sectionCount === "number" && (
                <span className="font-mono text-[0.4375rem] text-slate-500">
                  {summary.sectionCount} 区
                  {typeof summary.itemCount === "number" ? ` · ${summary.itemCount} 项` : ""}
                </span>
              )}
            </div>
            {shownSections.length > 0 ? (
              <div className="flex flex-wrap gap-1">
                {shownSections.map((name, idx) => (
                  <span
                    key={`${idx}-${name}`}
                    title={name}
                    style={{ borderColor: accent }}
                    className="max-w-full truncate rounded border bg-slate-50 px-1.5 py-[1px] text-[0.45rem] font-medium text-slate-700"
                  >
                    {name}
                  </span>
                ))}
                {extraSectionCount > 0 && (
                  <span className="rounded bg-slate-100 px-1 py-[1px] text-[0.4375rem] text-slate-500">
                    +{extraSectionCount}
                  </span>
                )}
              </div>
            ) : (
              <div className="rounded border border-dashed border-slate-200 bg-slate-50 px-1.5 py-2 text-center text-[0.45rem] text-slate-400">
                {hasFullConfig ? "已备份配置" : "旧快照无分区摘要"}
              </div>
            )}
          </div>

          {typeof summary?.pinnedCount === "number" && (
            <div className="flex items-center justify-between border-t border-slate-200 pt-1 text-[0.4375rem] text-slate-500">
              <span>Dock 固定入口</span>
              <span className="font-mono font-medium text-slate-700">
                {summary.pinnedCount} 项
              </span>
            </div>
          )}
        </div>

        <div className="col-span-7 flex min-h-0 flex-col gap-1 rounded-lg border border-slate-300 bg-white p-2 shadow-sm">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[0.475rem] font-semibold text-slate-600">
              工作区关联卡片
            </span>
            <span className="font-mono text-[0.4375rem] text-slate-500">
              {visibleCards.length} 卡
            </span>
          </div>
          {shownCards.length === 0 ? (
            <div className="flex flex-1 items-center justify-center text-[0.45rem] text-slate-400">
              暂无可见卡片
            </div>
          ) : (
            <div className="grid min-h-0 flex-1 grid-cols-3 content-start gap-1 overflow-hidden">
              {shownCards.map((cardSnap) => {
                const deleted = !currentCardIds.has(cardSnap.cardId);
                return (
                  <div
                    key={cardSnap.cardId}
                    title={deleted ? `${cardSnap.title} · 当前已删除` : cardSnap.title}
                    className={`truncate rounded border px-1.5 py-1 text-[0.4375rem] font-medium ${
                      deleted
                        ? "border-dashed border-amber-400 bg-amber-50 text-amber-700"
                        : "border-slate-200 bg-slate-50 text-slate-700"
                    }`}
                  >
                    {cardSnap.title}
                  </div>
                );
              })}
              {extraCardCount > 0 && (
                <div className="flex items-center justify-center rounded border border-slate-200 bg-slate-100 px-1 py-1 text-[0.4375rem] text-slate-500">
                  +{extraCardCount} 卡
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部快照状态说明 */}
      <div className="flex items-center justify-between gap-2 text-[0.45rem] text-slate-500">
        <span className="truncate font-mono">
          {ws?.layoutId || entry.themeLayoutId || "custom-workspace"}
        </span>
        <span className="shrink-0">
          {hasFullConfig
            ? "已备份工作区配置，恢复时同步还原"
            : "旧快照未备份工作区配置，仅记录底层卡片清单"}
        </span>
      </div>
    </div>
  );
}
