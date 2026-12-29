// 卡片条目网格与视图切换：磁贴流（宽条目）与方格墙（方形磁贴）共用一套尺寸指标
import { LayoutGrid, Rows3 } from "lucide-react";
import type { CardItem, OrganizerTileSize } from "../shared/types";
import {
  clampOrganizerTileSize,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import { EntryRow } from "./EntryRow";

export type TileView = "flow" | "grid";

interface TileGridProps {
  items: CardItem[];
  tileView?: TileView;
  tileSize?: OrganizerTileSize;
  singleClickOpen?: boolean;
  /** 本机路径失效的条目 ID 集合 */
  invalidItemIds?: Set<string>;
  /** 当前多选的条目 ID 集合 */
  selectedItemIds?: Set<string>;
  /** 是否处于多选模式 */
  selectionMode?: boolean;
  /** 是否允许拖起条目用于跨通用卡片批量移动 */
  draggableItems?: boolean;
  onSelectToggle?: (itemId: string, event: { shiftKey: boolean; ctrlOrMeta: boolean }) => void;
  onItemDragStart?: (itemId: string, event: React.DragEvent<HTMLDivElement>) => void;
  /** 优先于 HTML5 draggable 的 Pointer Events 拖拽入口（兼容 Windows WebView2） */
  onItemPointerDown?: (itemId: string, event: React.PointerEvent<HTMLDivElement>) => void;
  onLaunch: (item: CardItem) => void;
  onOpenTerminal: (path: string) => void;
  onCopyVault: (vaultId: string) => void;
  onRemove?: (itemId: string) => void;
  onRenameLocalPath?: (item: CardItem, nextPath: string, nextDisplayName: string) => void;
  onNativeContextMenuExecuted?: (item: CardItem) => void;
}

/**
 * 按磁贴流 / 方格墙渲染卡片条目，列宽与间距随卡片尺寸指标缩放
 */
export function TileGrid({
  items,
  tileView = "flow",
  tileSize,
  singleClickOpen = false,
  invalidItemIds,
  selectedItemIds,
  selectionMode = false,
  draggableItems = false,
  onSelectToggle,
  onItemDragStart,
  onItemPointerDown,
  onLaunch,
  onOpenTerminal,
  onCopyVault,
  onRemove,
  onRenameLocalPath,
  onNativeContextMenuExecuted,
}: TileGridProps) {
  const size = clampOrganizerTileSize(tileSize);
  const metrics =
    tileView === "grid"
      ? resolveGridTileMetrics(size.grid)
      : resolveFlowTileMetrics(size.flow);

  return (
    <div
      data-metro-view={tileView}
      data-metro-size={String(metrics.minWidth)}
      style={{
        gridTemplateColumns: `repeat(auto-fill, minmax(min(${metrics.minWidth}px, 100%), 1fr))`,
        gap: `${metrics.gap}px`,
      }}
      className="grid"
    >
      {items.map((item) => (
        <EntryRow
          key={item.id}
          item={item}
          tileView={tileView}
          tileSize={size}
          singleClickOpen={singleClickOpen}
          invalid={invalidItemIds?.has(item.id) ?? false}
          selected={selectedItemIds?.has(item.id) ?? false}
          selectionMode={selectionMode}
          draggable={draggableItems}
          onSelectToggle={onSelectToggle}
          onItemDragStart={onItemDragStart}
          onItemPointerDown={onItemPointerDown}
          onLaunch={onLaunch}
          onOpenTerminal={onOpenTerminal}
          onCopyVault={onCopyVault}
          onRemove={onRemove}
          onRenameLocalPath={onRenameLocalPath}
          onNativeContextMenuExecuted={onNativeContextMenuExecuted}
        />
      ))}
    </div>
  );
}

interface TileViewToggleProps {
  value: TileView;
  onChange: (next: TileView) => void;
}

/**
 * 磁贴流 / 方格墙切换按钮，与桌面整理卡保持一致的交互
 */
export function TileViewToggle({ value, onChange }: TileViewToggleProps) {
  return (
    <button
      type="button"
      data-testid="tile-view-toggle"
      title={value === "flow" ? "切换为方格墙" : "切换为磁贴流"}
      onClick={() => onChange(value === "flow" ? "grid" : "flow")}
      className="td-surface-tab inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[0.625rem]"
    >
      {value === "flow" ? (
        <>
          <LayoutGrid size={11} aria-hidden="true" />
          <span>方格墙</span>
        </>
      ) : (
        <>
          <Rows3 size={11} aria-hidden="true" />
          <span>磁贴流</span>
        </>
      )}
    </button>
  );
}
