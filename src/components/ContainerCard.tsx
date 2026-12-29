// 通用容器卡片：承载异构条目，支持拖拽文件/目录/URL、本机路径失效提示、按类型拆分、合并及跨通用卡批量拖拽
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CheckSquare, GitMerge, Scissors, Settings } from "lucide-react";
import {
  checkLocalPathsExist,
  copyVaultSecretAndScheduleClear,
  fetchUrlMetadata,
  launchTool,
  openFolderOrTerminal,
} from "../shared/ipc";
import { useContainerCardActions } from "../shared/containerCardContext";
import {
  CONTAINER_CARD_MERGE_DROP_EVENT,
  CONTAINER_CARD_MERGE_HOVER_EVENT,
} from "../shared/containerCardDragMerge";
import type {
  ContainerCardMergeDropDetail,
  ContainerCardMergeHoverDetail,
} from "../shared/containerCardDragMerge";
import {
  CONTAINER_ITEM_DRAG_DROP_EVENT,
  CONTAINER_ITEM_DRAG_HOVER_EVENT,
  startContainerItemPointerDrag,
} from "../shared/containerItemDrag";
import type {
  ContainerItemDragDropDetail,
  ContainerItemDragHoverDetail,
} from "../shared/containerItemDrag";
import {
  CONTAINER_ITEMS_MIME,
  getItemLocalPath,
  groupItemsByType,
  parseContainerItemsDrag,
  serializeContainerItemsDrag,
} from "../shared/containerCardHelpers";
import type { CardInstance, CardItem, DesktopRect } from "../shared/types";
import {
  NATIVE_DRAG_HOVER_EVENT,
  NATIVE_FILE_DROP_EVENT,
} from "../shared/useNativeFileDrop";
import type {
  NativeDragHoverDetail,
  NativeFileDropDetail,
} from "../shared/useNativeFileDrop";
import { AddEntryPopover } from "./AddEntryPopover";
import { CardShell } from "./CardShell";
import { CardSettingsModal } from "./CardSettingsModal";
import { MergeContainerModal, SplitContainerModal } from "./ContainerCardModals";
import { TileGrid, TileViewToggle } from "./TileGrid";
import type { TileView } from "./TileGrid";

interface Props {
  card: CardInstance;
  layoutLocked: boolean;
  singleClickOpen?: boolean;
  variant?: "desktop" | "drawer";
  drawerAxis?: "vertical" | "horizontal";
  onMoveInDrawer?: (direction: -1 | 1) => void;
  onModalOpenChange?: (open: boolean) => void;
  onUpdateCard: (next: CardInstance) => void;
  onUpdateLayout: (cardId: string, layout: DesktopRect, persist: boolean) => void;
  onDeleteCard: (cardId: string) => void;
}

const TOOL_EXT_PATTERN = /\.(exe|bat|cmd|ps1|sh)$/i;
const SCRIPT_EXT_PATTERN = /\.(bat|cmd|ps1|sh)$/i;

/** 判断拖拽文本是否为 HTTP/HTTPS 网页地址 */
function isHttpUrl(raw: string): boolean {
  return /^https?:\/\/\S+/i.test(raw.trim());
}

/** 通用异构条目容器卡片 */
export function ContainerCard({
  card,
  layoutLocked,
  singleClickOpen = false,
  variant = "desktop",
  drawerAxis = "vertical",
  onMoveInDrawer,
  onModalOpenChange,
  onUpdateCard,
  onUpdateLayout,
  onDeleteCard,
}: Props) {
  const actions = useContainerCardActions();
  const [addOpen, setAddOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [mergeState, setMergeState] = useState<{
    open: boolean;
    initialSourceIds: string[];
  }>({ open: false, initialSourceIds: [] });
  const [selectionMode, setSelectionMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [invalidItemIds, setInvalidItemIds] = useState<Set<string>>(() => new Set());
  const [dragOver, setDragOver] = useState(false);
  const [itemDragHover, setItemDragHover] = useState(false);
  const [cardMergeHover, setCardMergeHover] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  const lastSelectedIdRef = useRef<string | null>(null);
  const noticeTimerRef = useRef<number | null>(null);
  const cardRef = useRef(card);
  cardRef.current = card;
  const actionsRef = useRef(actions);
  actionsRef.current = actions;
  const onUpdateCardRef = useRef(onUpdateCard);
  onUpdateCardRef.current = onUpdateCard;

  const tileView: TileView =
    card.pluginConfig?.tileView === "grid" ? "grid" : "flow";

  const showNotice = useCallback((msg: string, ms = 3000) => {
    setStatusNotice(msg);
    if (noticeTimerRef.current !== null) {
      window.clearTimeout(noticeTimerRef.current);
    }
    noticeTimerRef.current = window.setTimeout(() => {
      setStatusNotice(null);
      noticeTimerRef.current = null;
    }, ms);
  }, []);

  useEffect(() => {
    return () => {
      if (noticeTimerRef.current !== null) {
        window.clearTimeout(noticeTimerRef.current);
      }
    };
  }, []);

  // 清理已不存在于当前卡片中的选中项
  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.length === 0) {
        return prev;
      }
      const valid = new Set(card.items.map((i) => i.id));
      const filtered = prev.filter((id) => valid.has(id));
      return filtered.length === prev.length ? prev : filtered;
    });
  }, [card.items]);

  // 批量只读检测本机路径有效性（不修改/删除条目，仅在 UI 标出失效角标）
  const localPathEntries = useMemo(
    () =>
      card.items
        .map((item) => ({ id: item.id, path: getItemLocalPath(item) }))
        .filter((entry): entry is { id: string; path: string } => Boolean(entry.path)),
    [card.items],
  );
  const localPathsKey = useMemo(
    () => localPathEntries.map((e) => e.path).sort().join("\n"),
    [localPathEntries],
  );

  const runPathCheck = useCallback(async () => {
    if (localPathEntries.length === 0) {
      setInvalidItemIds(new Set());
      return;
    }
    try {
      const uniquePaths = Array.from(new Set(localPathEntries.map((e) => e.path)));
      const map = await checkLocalPathsExist(uniquePaths);
      const nextInvalid = new Set<string>();
      for (const entry of localPathEntries) {
        if (map[entry.path] === false) {
          nextInvalid.add(entry.id);
        }
      }
      setInvalidItemIds(nextInvalid);
    } catch {
      // 探测异常时不误标失效
    }
  }, [localPathEntries]);

  useEffect(() => {
    void runPathCheck();
    const onFocus = () => void runPathCheck();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [localPathsKey, runPathCheck]);

  // 监听跨通用卡条目指针拖拽悬停/松手事件（绕开 WebView2 对 HTML5 draggable 的拦截）
  useEffect(() => {
    const onItemHover = (evt: Event) => {
      const detail = (evt as CustomEvent<ContainerItemDragHoverDetail>).detail;
      setItemDragHover(
        Boolean(
          detail &&
            detail.targetCardId === card.id &&
            detail.sourceCardId !== card.id,
        ),
      );
    };
    const onItemDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<ContainerItemDragDropDetail>).detail;
      if (
        !detail ||
        detail.targetCardId !== card.id ||
        detail.sourceCardId === card.id
      ) {
        return;
      }
      setItemDragHover(false);
      const result = actionsRef.current?.moveCardItems(
        detail.sourceCardId,
        card.id,
        detail.itemIds,
      );
      if (result) {
        showNotice(
          result.skippedDuplicates > 0
            ? `已移入 ${result.movedCount} 项（去重跳过 ${result.skippedDuplicates} 项）`
            : `已移入 ${result.movedCount} 项`,
        );
      }
    };
    window.addEventListener(CONTAINER_ITEM_DRAG_HOVER_EVENT, onItemHover);
    window.addEventListener(CONTAINER_ITEM_DRAG_DROP_EVENT, onItemDrop);
    return () => {
      window.removeEventListener(CONTAINER_ITEM_DRAG_HOVER_EVENT, onItemHover);
      window.removeEventListener(CONTAINER_ITEM_DRAG_DROP_EVENT, onItemDrop);
    };
  }, [card.id, showNotice]);

  // 监听整卡拖动合并悬停/松手事件（来自 CardShell 外置协调器）
  useEffect(() => {
    const onHover = (evt: Event) => {
      const detail = (evt as CustomEvent<ContainerCardMergeHoverDetail>).detail;
      setCardMergeHover(Boolean(detail && detail.targetCardId === card.id));
    };
    const onDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<ContainerCardMergeDropDetail>).detail;
      if (!detail || detail.targetCardId !== card.id || detail.sourceCardId === card.id) {
        return;
      }
      setCardMergeHover(false);
      setMergeState({ open: true, initialSourceIds: [detail.sourceCardId] });
      onModalOpenChange?.(true);
    };
    window.addEventListener(CONTAINER_CARD_MERGE_HOVER_EVENT, onHover);
    window.addEventListener(CONTAINER_CARD_MERGE_DROP_EVENT, onDrop);
    return () => {
      window.removeEventListener(CONTAINER_CARD_MERGE_HOVER_EVENT, onHover);
      window.removeEventListener(CONTAINER_CARD_MERGE_DROP_EVENT, onDrop);
    };
  }, [card.id, onModalOpenChange]);

  // 监听原生外部文件拖放
  useEffect(() => {
    const handleHover = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeDragHoverDetail>).detail;
      setDragOver(detail?.cardId === card.id);
    };
    const handleNativeDrop = (evt: Event) => {
      const detail = (evt as CustomEvent<NativeFileDropDetail>).detail;
      if (!detail || detail.cardId !== card.id || detail.items.length === 0) {
        return;
      }
      setDragOver(false);
      const now = new Date().toISOString();
      const created: CardItem[] = detail.items.map((item) => {
        const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (item.isDir || item.kind === "folder") {
          return {
            id,
            type: "folder",
            title: item.name,
            targetPath: item.path,
            createdAt: now,
            updatedAt: now,
          };
        }
        if (item.kind === "tool") {
          return {
            id,
            type: "tool",
            title: item.name,
            toolConfig: {
              path: item.path,
              subtype: item.subtype === "script" ? "script" : "exe",
            },
            createdAt: now,
            updatedAt: now,
          };
        }
        return {
          id,
          type: "file",
          title: item.name,
          targetPath: item.path,
          createdAt: now,
          updatedAt: now,
        };
      });
      const latest = cardRef.current;
      onUpdateCardRef.current({
        ...latest,
        items: [...latest.items, ...created],
      });
    };
    window.addEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
    window.addEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    return () => {
      window.removeEventListener(NATIVE_DRAG_HOVER_EVENT, handleHover);
      window.removeEventListener(NATIVE_FILE_DROP_EVENT, handleNativeDrop);
    };
  }, [card.id]);

  const setAddModalOpen = (open: boolean) => {
    setAddOpen(open);
    onModalOpenChange?.(open);
  };

  const appendItems = (incoming: CardItem[]) => {
    if (incoming.length === 0) {
      return;
    }
    onUpdateCard({
      ...card,
      items: [...card.items, ...incoming],
    });
  };

  const handleLaunchItem = async (item: CardItem) => {
    if (item.type === "tool" && item.toolConfig) {
      await launchTool({
        path: item.toolConfig.path,
        args: item.toolConfig.args,
        workingDir: item.toolConfig.workingDir,
        silent: item.toolConfig.silent,
      });
      return;
    }
    if (item.type === "folder" && item.targetPath) {
      await openFolderOrTerminal(item.targetPath, false);
      return;
    }
    if (item.type === "file" && item.targetPath) {
      await launchTool({ path: item.targetPath });
      return;
    }
    if (item.type === "url" && item.url) {
      await launchTool({ path: item.url });
    }
  };

  const handleCopyVault = async (vaultId: string) => {
    try {
      await copyVaultSecretAndScheduleClear(vaultId);
      showNotice("凭据已复制，30 秒后自动清空剪贴板");
    } catch (err) {
      showNotice(err instanceof Error ? err.message : "复制失败");
    }
  };

  const handleSelectToggle = (
    itemId: string,
    event: { shiftKey: boolean; ctrlOrMeta: boolean },
  ) => {
    if (event.shiftKey && lastSelectedIdRef.current) {
      const fromIdx = card.items.findIndex((i) => i.id === lastSelectedIdRef.current);
      const toIdx = card.items.findIndex((i) => i.id === itemId);
      if (fromIdx !== -1 && toIdx !== -1) {
        const [start, end] = fromIdx <= toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
        const rangeIds = card.items.slice(start, end + 1).map((i) => i.id);
        setSelectedIds((prev) => Array.from(new Set([...prev, ...rangeIds])));
        return;
      }
    }
    lastSelectedIdRef.current = itemId;
    setSelectedIds((prev) =>
      prev.includes(itemId) ? prev.filter((id) => id !== itemId) : [...prev, itemId],
    );
  };

  const handleItemPointerDown = (
    itemId: string,
    event: React.PointerEvent<HTMLDivElement>,
  ) => {
    if (!actions || event.button !== 0) {
      return;
    }
    if ((event.target as HTMLElement).closest("button, input, textarea, select")) {
      return;
    }
    const dragIds =
      selectedIds.length > 0 && selectedIds.includes(itemId)
        ? selectedIds
        : [itemId];
    const draggedItem = card.items.find((i) => i.id === itemId);
    startContainerItemPointerDrag({
      sourceCardId: card.id,
      itemIds: dragIds,
      label: draggedItem?.title ?? `${dragIds.length} 项`,
      startX: event.clientX,
      startY: event.clientY,
      captureEl: event.currentTarget,
      pointerId: event.pointerId,
    });
  };

  const handleItemDragStart = (
    itemId: string,
    event: React.DragEvent<HTMLDivElement>,
  ) => {
    const dragIds =
      selectedIds.length > 0 && selectedIds.includes(itemId)
        ? selectedIds
        : [itemId];
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData(
      CONTAINER_ITEMS_MIME,
      serializeContainerItemsDrag(card.id, dragIds),
    );
    event.stopPropagation();
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setDragOver(false);

    // 1. 优先处理跨通用卡片批量条目移动（与外部文件拖放彻底隔离）
    const internalRaw = e.dataTransfer.getData(CONTAINER_ITEMS_MIME);
    if (internalRaw) {
      const payload = parseContainerItemsDrag(internalRaw);
      if (payload && payload.sourceCardId !== card.id && actions) {
        const result = actions.moveCardItems(
          payload.sourceCardId,
          card.id,
          payload.itemIds,
        );
        if (result) {
          showNotice(
            result.skippedDuplicates > 0
              ? `已移入 ${result.movedCount} 项（去重跳过 ${result.skippedDuplicates} 项）`
              : `已移入 ${result.movedCount} 项`,
          );
        }
      }
      return;
    }

    const now = new Date().toISOString();
    const created: CardItem[] = [];

    const uriText =
      e.dataTransfer.getData("text/uri-list") ||
      e.dataTransfer.getData("text/plain");
    if (uriText && isHttpUrl(uriText)) {
      const cleanUrl = uriText.trim().split(/\s+/)[0];
      let title = cleanUrl;
      try {
        const meta = await fetchUrlMetadata(cleanUrl);
        if (meta.title) {
          title = meta.title;
        }
      } catch {
        // 抓取元数据失败时保留 URL 作为标题
      }
      created.push({
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: "url",
        title,
        subtitle: cleanUrl,
        url: cleanUrl,
        createdAt: now,
        updatedAt: now,
      });
      appendItems(created);
      return;
    }

    const files = Array.from(e.dataTransfer.files ?? []);
    if (files.length > 0) {
      for (const file of files) {
        const fileWithPath = file as File & { path?: string };
        const fullPath = fileWithPath.path ?? file.name;
        const id = `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        if (TOOL_EXT_PATTERN.test(fullPath)) {
          created.push({
            id,
            type: "tool",
            title: file.name,
            toolConfig: {
              path: fullPath,
              subtype: SCRIPT_EXT_PATTERN.test(fullPath) ? "script" : "exe",
            },
            createdAt: now,
            updatedAt: now,
          });
        } else {
          created.push({
            id,
            type: "file",
            title: file.name,
            targetPath: fullPath,
            createdAt: now,
            updatedAt: now,
          });
        }
      }
      appendItems(created);
      return;
    }

    if (uriText && uriText.trim()) {
      const pathText = uriText.trim();
      const baseName = pathText.split(/[\\/]/).filter(Boolean).pop() ?? pathText;
      created.push({
        id: `item-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        type: TOOL_EXT_PATTERN.test(pathText) ? "tool" : "file",
        title: baseName,
        targetPath: pathText,
        toolConfig: TOOL_EXT_PATTERN.test(pathText)
          ? {
              path: pathText,
              subtype: SCRIPT_EXT_PATTERN.test(pathText) ? "script" : "exe",
            }
          : undefined,
        createdAt: now,
        updatedAt: now,
      });
      appendItems(created);
    }
  };

  const canSplit = useMemo(
    () => groupItemsByType(card.items).length >= 2 && Boolean(actions),
    [actions, card.items],
  );
  const mergeCandidates = useMemo(
    () => (actions ? actions.containerCards.filter((c) => c.id !== card.id) : []),
    [actions, card.id],
  );
  const selectedIdSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  return (
    <>
      <CardShell
        card={card}
        layoutLocked={layoutLocked}
        variant={variant}
        drawerAxis={drawerAxis}
        onMoveInDrawer={onMoveInDrawer}
        onUpdateCard={onUpdateCard}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={onDeleteCard}
        extraHeaderActions={
          <button
            type="button"
            title="卡片设置"
            onClick={(e) => {
              e.stopPropagation();
              setSettingsOpen(true);
              onModalOpenChange?.(true);
            }}
            className="w-6 h-6 rounded-lg flex items-center justify-center text-xs td-surface-hover text-[var(--td-text-primary)]"
          >
            <Settings size={13} strokeWidth={2} aria-hidden="true" />
          </button>
        }
      >
        <div
          onDragOver={(e) => {
            e.preventDefault();
            e.stopPropagation();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={handleDrop}
          className={`relative min-h-full space-y-1.5 rounded-xl transition ${
            dragOver || itemDragHover || cardMergeHover
              ? "ring-2 ring-[var(--td-accent)] td-surface-item p-1"
              : ""
          }`}
        >
          {itemDragHover && !cardMergeHover && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl td-backdrop">
              <span className="px-3 py-1.5 rounded-full td-modal-surface border td-border-soft text-xs font-medium text-[var(--td-text-primary)] shadow">
                松开移入「{card.title}」
              </span>
            </div>
          )}

          {cardMergeHover && (
            <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center rounded-xl td-backdrop">
              <span className="px-3 py-1.5 rounded-full td-modal-surface border td-border-soft text-xs font-medium text-[var(--td-text-primary)] shadow">
                松开以合并到「{card.title}」
              </span>
            </div>
          )}

          {statusNotice && (
            <div className="px-2 py-1 rounded-lg bg-emerald-500/15 text-emerald-700 text-[0.625rem]">
              {statusNotice}
            </div>
          )}

          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-1.5">
              <span className="px-0.5 text-[0.625rem] text-[var(--td-text-muted)]">
                {selectedIds.length > 0
                  ? `已选 ${selectedIds.length} 项`
                  : `${card.items.length} 个条目`}
                {invalidItemIds.size > 0 && (
                  <span className="ml-1.5 text-amber-700">
                    · {invalidItemIds.size} 项失效
                  </span>
                )}
              </span>
              <div className="flex flex-wrap items-center gap-1">
                {card.items.length > 0 && (
                  <button
                    type="button"
                    title={selectionMode ? "退出多选" : "多选以跨卡片批量拖拽"}
                    onClick={() => {
                      setSelectionMode((prev) => {
                        if (prev) {
                          setSelectedIds([]);
                        }
                        return !prev;
                      });
                    }}
                    className={`inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[0.625rem] transition ${
                      selectionMode || selectedIds.length > 0
                        ? "bg-[var(--td-accent)] text-white"
                        : "td-surface-tab"
                    }`}
                  >
                    <CheckSquare size={11} aria-hidden="true" />
                    <span>多选</span>
                  </button>
                )}
                {canSplit && (
                  <button
                    type="button"
                    data-testid="container-split-btn"
                    title="按内容类型拆分为多个通用卡片"
                    onClick={() => {
                      setSplitOpen(true);
                      onModalOpenChange?.(true);
                    }}
                    className="td-surface-tab inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[0.625rem]"
                  >
                    <Scissors size={11} aria-hidden="true" />
                    <span>拆分</span>
                  </button>
                )}
                {mergeCandidates.length > 0 && (
                  <button
                    type="button"
                    data-testid="container-merge-btn"
                    title="合并其他通用卡片到此处"
                    onClick={() => {
                      setMergeState({ open: true, initialSourceIds: [] });
                      onModalOpenChange?.(true);
                    }}
                    className="td-surface-tab inline-flex items-center gap-1 px-1.5 py-1 rounded-lg text-[0.625rem]"
                  >
                    <GitMerge size={11} aria-hidden="true" />
                    <span>合并</span>
                  </button>
                )}
                <button
                  type="button"
                  data-testid="container-add-entry"
                  onClick={() => setAddModalOpen(true)}
                  className="td-surface-tab inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[0.625rem]"
                >
                  ＋ 添加条目
                </button>
                <TileViewToggle
                  value={tileView}
                  onChange={(next) =>
                    onUpdateCard({
                      ...card,
                      pluginConfig: {
                        ...(card.pluginConfig ?? {}),
                        tileView: next,
                      },
                    })
                  }
                />
              </div>
            </div>

            {card.items.length === 0 ? (
              <div className="h-28 flex flex-col items-center justify-center text-center px-3 text-[0.6875rem] text-[var(--td-text-muted)] border border-dashed td-border-soft rounded-xl">
                <span>暂无条目</span>
                <span className="text-[0.625rem] mt-1">
                  拖拽文件、目录、网址或其他通用卡条目到此处
                </span>
              </div>
            ) : (
              <TileGrid
                items={card.items}
                tileView={tileView}
                tileSize={card.tileSize}
                singleClickOpen={singleClickOpen}
                invalidItemIds={invalidItemIds}
                selectedItemIds={selectedIdSet}
                selectionMode={selectionMode}
                draggableItems={Boolean(actions)}
                onSelectToggle={handleSelectToggle}
                onItemDragStart={handleItemDragStart}
                onItemPointerDown={handleItemPointerDown}
                onLaunch={handleLaunchItem}
                onOpenTerminal={(path) => openFolderOrTerminal(path, true)}
                onCopyVault={handleCopyVault}
                onRemove={(itemId) =>
                  onUpdateCard({
                    ...card,
                    items: card.items.filter((i) => i.id !== itemId),
                  })
                }
                onRenameLocalPath={(targetItem, nextPath, nextDisplayName) => {
                  const latest = cardRef.current;
                  onUpdateCardRef.current({
                    ...latest,
                    items: latest.items.map((entry) => {
                      if (entry.id !== targetItem.id) {
                        return entry;
                      }
                      const now = new Date().toISOString();
                      if (entry.type === "tool" && entry.toolConfig) {
                        return {
                          ...entry,
                          title: nextDisplayName,
                          targetPath: entry.targetPath ? nextPath : entry.targetPath,
                          toolConfig: { ...entry.toolConfig, path: nextPath },
                          updatedAt: now,
                        };
                      }
                      return {
                        ...entry,
                        title: nextDisplayName,
                        targetPath: nextPath,
                        updatedAt: now,
                      };
                    }),
                  });
                }}
              />
            )}
          </div>
        </div>
      </CardShell>

      <AddEntryPopover
        open={addOpen}
        onAddItem={(newItem) => appendItems([newItem])}
        onClose={() => setAddModalOpen(false)}
      />

      {settingsOpen && (
        <CardSettingsModal
          card={card}
          withTileSize
          onClose={() => {
            setSettingsOpen(false);
            onModalOpenChange?.(false);
          }}
          onChange={(patch) => onUpdateCard({ ...card, ...patch })}
        />
      )}

      {splitOpen && actions && (
        <SplitContainerModal
          card={card}
          onClose={() => {
            setSplitOpen(false);
            onModalOpenChange?.(false);
          }}
          onConfirm={(selectedTypes, removeOriginalWhenEmpty) => {
            const count = actions.splitContainerCard(
              card.id,
              selectedTypes,
              removeOriginalWhenEmpty,
            );
            setSplitOpen(false);
            onModalOpenChange?.(false);
            if (count > 0) {
              showNotice(`已拆分为 ${count} 张通用卡片`);
            }
          }}
        />
      )}

      {mergeState.open && actions && (
        <MergeContainerModal
          targetCard={card}
          candidates={mergeCandidates}
          initialSourceIds={mergeState.initialSourceIds}
          onClose={() => {
            setMergeState({ open: false, initialSourceIds: [] });
            onModalOpenChange?.(false);
          }}
          onConfirm={(sourceCardIds, keepSources) => {
            const res = actions.mergeContainerCards(
              card.id,
              sourceCardIds,
              keepSources,
            );
            setMergeState({ open: false, initialSourceIds: [] });
            onModalOpenChange?.(false);
            if (res) {
              showNotice(
                res.skippedDuplicates > 0
                  ? `已合并新增 ${res.addedCount} 项（去重 ${res.skippedDuplicates} 项）`
                  : `已合并新增 ${res.addedCount} 项`,
              );
            }
          }}
        />
      )}
    </>
  );
}
