// 卡片内部异构条目 Metro 宽磁贴渲染组件（工具、文件夹、文件、网页、随笔、保险箱引用）
import type { CSSProperties, MouseEvent } from "react";
import {
  clampOrganizerTileSize,
  resolveCardItemTileVisual,
  resolveFlowTileMetrics,
  resolveGridTileMetrics,
} from "../shared/metroTileStyle";
import {
  openDeckContextMenu,
  resolveCardItemLocalPath,
} from "../shared/nativeContextMenu";
import { selectTileElement } from "../shared/tileSelection";
import type { CardItem, OrganizerTileSize } from "../shared/types";
import { useThemeFontScale } from "../shared/useThemeFontScale";
import { MetroTileIcon } from "./MetroTileIcon";

interface Props {
  item: CardItem;
  singleClickOpen?: boolean;
  /** 卡片磁贴视图：磁贴流（宽条目）/ 方格墙（方形磁贴） */
  tileView?: "flow" | "grid";
  /** 卡片级磁贴尺寸，控制条目高度与图标字号缩放 */
  tileSize?: OrganizerTileSize;
  /** 本机路径是否已检测失效（仅降权并显示角标，不删除数据） */
  invalid?: boolean;
  /** 多选状态 */
  selected?: boolean;
  /** 是否处于显式多选模式（单击切换选中而非打开） */
  selectionMode?: boolean;
  /** 是否允许拖起用于跨通用卡片批量移动 */
  draggable?: boolean;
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
 * 按条目类型呈现差异化视觉标记与悬停快捷操作
 */
export function EntryRow({
  item,
  singleClickOpen = false,
  tileView = "flow",
  tileSize,
  invalid = false,
  selected = false,
  selectionMode = false,
  draggable = false,
  onSelectToggle,
  onItemDragStart,
  onItemPointerDown,
  onLaunch,
  onOpenTerminal,
  onCopyVault,
  onRemove,
  onRenameLocalPath,
  onNativeContextMenuExecuted,
}: Props) {
  const handleActivate = () => {
    if (item.type === "vault" && item.vaultId) {
      onCopyVault(item.vaultId);
      return;
    }
    onLaunch(item);
  };

  const handleContextMenu = (e: MouseEvent<HTMLDivElement>) => {
    selectTileElement(e.currentTarget);
    const localPath = resolveCardItemLocalPath(item);
    if (localPath) {
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "local-path",
        path: localPath,
        x: e.clientX,
        y: e.clientY,
        isDir: item.type === "folder",
        title: item.title,
        shiftKey: e.shiftKey,
        onRemove: onRemove ? () => onRemove(item.id) : undefined,
        onRenamed: onRenameLocalPath
          ? (res) => {
              const lower = res.newName.toLowerCase();
              const displayName =
                (lower.endsWith(".lnk") || lower.endsWith(".url")) &&
                res.newName.length > 4
                  ? res.newName.slice(0, -4)
                  : res.newName;
              onRenameLocalPath(item, res.newPath, displayName);
            }
          : undefined,
        onExecuted: () => {
          onNativeContextMenuExecuted?.(item);
        },
      });
      return;
    }

    if (item.type === "url" && item.url) {
      const targetUrl = item.url;
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "custom",
        title: item.title,
        subtitle: targetUrl,
        badge: "网址",
        iconKind: "url",
        x: e.clientX,
        y: e.clientY,
        actions: [
          {
            id: "open-url",
            label: "打开网页",
            shortcut: "Enter",
            icon: "open",
            primary: true,
            onSelect: () => onLaunch(item),
          },
          {
            id: "copy-url",
            label: "复制网址",
            icon: "link",
            feedbackText: "已复制网页地址",
            onSelect: async () => {
              await navigator.clipboard?.writeText(targetUrl);
            },
          },
          ...(onRemove
            ? [
                {
                  id: "remove-item",
                  label: "从卡片移除",
                  icon: "remove" as const,
                  danger: true,
                  feedbackText: "已从卡片移除",
                  onSelect: () => onRemove(item.id),
                },
              ]
            : []),
        ],
      });
      return;
    }

    if (item.type === "vault" && item.vaultId) {
      const targetVaultId = item.vaultId;
      e.preventDefault();
      e.stopPropagation();
      openDeckContextMenu({
        kind: "custom",
        title: item.title,
        subtitle: item.subtitle ?? "加密凭据",
        badge: "凭据",
        iconKind: "vault",
        x: e.clientX,
        y: e.clientY,
        actions: [
          {
            id: "copy-vault",
            label: "复制凭据（30s 自动清空）",
            shortcut: "Enter",
            icon: "copy",
            primary: true,
            onSelect: () => onCopyVault(targetVaultId),
          },
          ...(onRemove
            ? [
                {
                  id: "remove-item",
                  label: "从卡片移除",
                  icon: "remove" as const,
                  danger: true,
                  feedbackText: "已从卡片移除",
                  onSelect: () => onRemove(item.id),
                },
              ]
            : []),
        ],
      });
    }
  };

  const visual = resolveCardItemTileVisual(item);
  const iconShapeClass =
    visual.shape === "folder"
      ? "td-metro-entry-icon-folder"
      : visual.shape === "file"
        ? "td-metro-entry-icon-file"
        : "";
  const detailText =
    item.type === "vault"
      ? `${item.subtitle ?? ""} · ••••••••`
      : item.subtitle ??
        (item.type === "url" ? visual.metaText : undefined) ??
        item.targetPath ??
        item.toolConfig?.path ??
        visual.metaText;

  const actionTitle = invalid
    ? `本机未找到路径：${item.toolConfig?.path ?? item.targetPath ?? ""}`
    : selectionMode
      ? "点击选中/取消选中"
      : item.type === "vault"
        ? singleClickOpen
          ? "单击复制凭据"
          : "双击复制凭据"
        : singleClickOpen
          ? "单击打开"
          : "双击打开";

  const resolvedSize = clampOrganizerTileSize(tileSize);
  // 磁贴字号不能靠 rem 自动缩放（字号是内联 px），这里订阅全局缩放再交给度量函数封顶
  const fontScale = useThemeFontScale();
  const flowMetrics = resolveFlowTileMetrics(resolvedSize.flow, fontScale);
  const gridMetrics = resolveGridTileMetrics(resolvedSize.grid, fontScale);
  const isGrid = tileView === "grid";

  const actions = (
    <>
      {item.type === "folder" && item.targetPath && (
        <button
          type="button"
          title="在终端打开"
          onClick={(e) => {
            e.stopPropagation();
            onOpenTerminal(item.targetPath ?? "");
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="px-1.5 py-0.5 rounded-lg td-surface-hover hover:td-backdrop text-[0.625rem] font-mono text-[var(--td-text-primary)]"
        >
          &gt;_
        </button>
      )}

      {onRemove && (
        <button
          type="button"
          title="移除条目"
          onClick={(e) => {
            e.stopPropagation();
            onRemove(item.id);
          }}
          onDoubleClick={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
          className="px-1.5 py-0.5 rounded-lg bg-rose-500/15 hover:bg-rose-500/25 text-[0.625rem] text-rose-700"
        >
          ×
        </button>
      )}
    </>
  );

  return (
    <div
      tabIndex={0}
      title={actionTitle}
      draggable={draggable && !onItemPointerDown}
      data-selectable-tile="true"
      data-item-id={item.id}
      data-invalid-path={invalid ? "true" : undefined}
      data-selected={selected ? "true" : undefined}
      data-metro-tone={visual.tone}
      data-metro-view={tileView}
      data-metro-size={String(isGrid ? gridMetrics.minWidth : flowMetrics.minWidth)}
      style={
        {
          "--tile-rgb": visual.rgb,
          height: `${isGrid ? gridMetrics.height : flowMetrics.height}px`,
          padding: isGrid
            ? `${gridMetrics.pad}px`
            : `${flowMetrics.padY}px ${flowMetrics.padX}px`,
          gap: isGrid ? undefined : `${flowMetrics.innerGap}px`,
        } as CSSProperties
      }
      onDragStart={
        draggable && !onItemPointerDown && onItemDragStart
          ? (e) => onItemDragStart(item.id, e)
          : undefined
      }
      onPointerDown={
        draggable && onItemPointerDown
          ? (e) => onItemPointerDown(item.id, e)
          : undefined
      }
      onClick={(e) => {
        const ctrlOrMeta = e.ctrlKey || e.metaKey;
        if (onSelectToggle && (selectionMode || ctrlOrMeta || e.shiftKey)) {
          e.preventDefault();
          e.stopPropagation();
          onSelectToggle(item.id, { shiftKey: e.shiftKey, ctrlOrMeta });
          return;
        }
        selectTileElement(e.currentTarget);
        if (singleClickOpen) {
          handleActivate();
        }
      }}
      onDoubleClick={
        !singleClickOpen && !selectionMode ? handleActivate : undefined
      }
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (selectionMode && onSelectToggle) {
            onSelectToggle(item.id, { shiftKey: e.shiftKey, ctrlOrMeta: false });
          } else {
            handleActivate();
          }
        }
      }}
      onContextMenu={handleContextMenu}
      className={`group td-metro-entry td-card-item relative cursor-pointer select-none min-w-0 ${
        isGrid
          ? "flex flex-col justify-between"
          : "flex items-center justify-between gap-1.5"
      } ${invalid ? "opacity-60" : ""} ${
        selected ? "ring-2 ring-[var(--td-accent)]" : ""
      }`}
    >
      {isGrid ? (
        <>
          <div className="flex items-start justify-between gap-1 w-full min-w-0">
            <span
              style={{
                width: `${gridMetrics.iconBox}px`,
                height: `${gridMetrics.iconBox}px`,
              }}
              className={`td-metro-entry-icon ${iconShapeClass} flex items-center justify-center shrink-0`}
            >
              <MetroTileIcon kind={visual.iconKind} size={gridMetrics.iconGlyph} />
            </span>
            <span
              data-td-tile-badge="true"
              style={{ fontSize: `${gridMetrics.badgeSize}px` }}
              className={`px-1.5 py-[1px] font-mono font-bold leading-none shrink-0 td-metro-entry-badge ${
                invalid ? "text-amber-700" : ""
              }`}
            >
              {invalid ? "失效" : visual.badge}
            </span>
          </div>
          <span
            style={{ fontSize: `${gridMetrics.titleSize}px` }}
            className="font-semibold leading-[1.2] line-clamp-2 break-words w-full text-[var(--td-text-primary)]"
          >
            {item.title}
          </span>
          <div className="absolute right-1 bottom-1 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
            {actions}
          </div>
        </>
      ) : (
        <>
          <div
            className="flex items-center min-w-0 flex-1"
            style={{ gap: `${flowMetrics.innerGap}px` }}
          >
            <span
              style={{
                width: `${flowMetrics.iconBox}px`,
                height: `${flowMetrics.iconBox}px`,
              }}
              className={`td-metro-entry-icon ${iconShapeClass} flex items-center justify-center shrink-0`}
            >
              <MetroTileIcon kind={visual.iconKind} size={flowMetrics.iconGlyph} />
            </span>

            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  style={{ fontSize: `${flowMetrics.titleSize}px` }}
                  className="font-semibold leading-tight truncate text-[var(--td-text-primary)]"
                >
                  {item.title}
                </span>
                <span
                  data-td-tile-badge="true"
                  style={{ fontSize: `${flowMetrics.badgeSize}px` }}
                  className={`px-1.5 py-[1px] font-mono font-bold leading-none shrink-0 td-metro-entry-badge ${
                    invalid ? "text-amber-700" : ""
                  }`}
                >
                  {invalid ? "失效" : visual.badge}
                </span>
              </div>
              <div
                data-td-tile-subtitle="true"
                style={{ fontSize: `${flowMetrics.metaSize}px` }}
                className="leading-tight truncate text-[var(--td-text-muted)] mt-0.5"
              >
                {detailText}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
            {actions}
          </div>
        </>
      )}
    </div>
  );
}
