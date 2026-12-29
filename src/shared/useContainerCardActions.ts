// 通用容器卡片跨卡操作 Hook（原子批量移动、按类型拆分并自动找空位、去重合并）
import { useCallback, useMemo, useRef } from "react";
import type {
  ContainerCardActionsValue,
  MergeContainerCardsResult,
  MoveCardItemsResult,
} from "./containerCardContext";
import {
  applyMoveCardItems,
  groupItemsByType,
  mergeUniqueCardItems,
} from "./containerCardHelpers";
import { findEmptyDesktopSlot } from "./layoutEngine";
import type { SafeInsets, SlotBounds } from "./layoutEngine";
import type { CardInstance, DesktopRect, EntryType } from "./types";

interface Options {
  cards: CardInstance[];
  onBatchUpdateCards: (next: CardInstance[]) => void;
  getViewportSize?: () => { width: number; height: number };
}

/** 构造可供 ContainerCardActionsProvider 注入的跨卡操作集合 */
export function useContainerCardActionsValue({
  cards,
  onBatchUpdateCards,
  getViewportSize,
}: Options): ContainerCardActionsValue {
  const cardsRef = useRef(cards);
  cardsRef.current = cards;

  const containerCards = useMemo(
    () => cards.filter((c) => c.kind === "container" && !c.hidden),
    [cards],
  );

  const moveCardItems = useCallback(
    (
      sourceCardId: string,
      targetCardId: string,
      itemIds: string[],
    ): MoveCardItemsResult | null => {
      const result = applyMoveCardItems(
        cardsRef.current,
        sourceCardId,
        targetCardId,
        itemIds,
      );
      if (!result) {
        return null;
      }
      cardsRef.current = result.nextCards;
      onBatchUpdateCards(result.nextCards);
      return {
        movedCount: result.movedCount,
        skippedDuplicates: result.skippedDuplicates,
      };
    },
    [onBatchUpdateCards],
  );

  const splitContainerCard = useCallback(
    (
      sourceCardId: string,
      selectedTypes: EntryType[],
      removeOriginalWhenEmpty: boolean,
    ): number => {
      const current = cardsRef.current;
      const source = current.find(
        (c) => c.id === sourceCardId && c.kind === "container",
      );
      if (!source || selectedTypes.length === 0) {
        return 0;
      }
      const selectedSet = new Set(selectedTypes);
      const groups = groupItemsByType(source.items).filter((g) =>
        selectedSet.has(g.type),
      );
      if (groups.length === 0) {
        return 0;
      }

      const vp = getViewportSize?.() ?? {
        width: typeof window !== "undefined" ? Math.max(window.innerWidth, 800) : 1280,
        height: typeof window !== "undefined" ? Math.max(window.innerHeight, 600) : 720,
      };
      const safeInsets: SafeInsets = { top: 24, bottom: 24, left: 24, right: 24 };
      const baseLayout = source.desktopLayout;
      const bounds: SlotBounds = {
        minX: 24,
        maxRight: Math.max(360, vp.width - 24),
        page: baseLayout.page,
        safeInsets,
      };

      const remainingItems = source.items.filter(
        (item) => !selectedSet.has(item.type),
      );
      const baseList =
        remainingItems.length === 0 && removeOriginalWhenEmpty
          ? current.filter((c) => c.id !== source.id)
          : current.map((c) =>
              c.id === source.id ? { ...c, items: remainingItems } : c,
            );

      const maxOrder = current.reduce(
        (max, c) => Math.max(max, c.drawerOrder ?? 0),
        0,
      );
      const created: CardInstance[] = [];
      let occupied = [...baseList];

      groups.forEach((group, idx) => {
        const size = {
          width: baseLayout.width,
          height: Math.max(224, Math.min(baseLayout.height, 320)),
        };
        const slot = findEmptyDesktopSlot(occupied, size, vp, bounds);
        const desktopLayout: DesktopRect = {
          ...slot,
          page: baseLayout.page,
        };
        const newCard: CardInstance = {
          id: `card-${Date.now()}-${group.type}-${idx}`,
          kind: "container",
          title: `${source.title} · ${group.label}`,
          pluginConfig: source.pluginConfig ? { ...source.pluginConfig } : undefined,
          items: group.items,
          hidden: false,
          hiddenInDrawer: source.hiddenInDrawer,
          pinnedInDrawer: source.pinnedInDrawer,
          desktopLayout,
          tileSize: source.tileSize,
          appearanceVariant: source.appearanceVariant,
          drawerOrder: maxOrder + idx + 1,
        };
        created.push(newCard);
        occupied = [...occupied, newCard];
      });

      const nextCards = [...baseList, ...created];
      cardsRef.current = nextCards;
      onBatchUpdateCards(nextCards);
      return created.length;
    },
    [getViewportSize, onBatchUpdateCards],
  );

  const mergeContainerCards = useCallback(
    (
      targetCardId: string,
      sourceCardIds: string[],
      keepSources: boolean,
    ): MergeContainerCardsResult | null => {
      const current = cardsRef.current;
      const target = current.find(
        (c) => c.id === targetCardId && c.kind === "container",
      );
      if (!target) {
        return null;
      }
      const sourceSet = new Set(
        sourceCardIds.filter((id) => id !== targetCardId),
      );
      const sources = current.filter(
        (c) => c.kind === "container" && sourceSet.has(c.id),
      );
      if (sources.length === 0) {
        return null;
      }
      const incoming = sources.flatMap((c) => c.items);
      const mergeRes = mergeUniqueCardItems(target.items, incoming);
      const nextCards = current
        .filter((c) => keepSources || !sourceSet.has(c.id))
        .map((c) =>
          c.id === targetCardId ? { ...c, items: mergeRes.merged } : c,
        );
      cardsRef.current = nextCards;
      onBatchUpdateCards(nextCards);
      return {
        addedCount: mergeRes.addedCount,
        skippedDuplicates: mergeRes.skippedDuplicates,
        sameTitleConflicts: mergeRes.sameTitleConflicts,
      };
    },
    [onBatchUpdateCards],
  );

  return useMemo(
    () => ({
      containerCards,
      moveCardItems,
      splitContainerCard,
      mergeContainerCards,
    }),
    [containerCards, mergeContainerCards, moveCardItems, splitContainerCard],
  );
}
