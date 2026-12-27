// 通用容器卡片跨卡操作上下文（避免向 CardContent / MechanicalReelStage 层层透传多个回调）
import { createContext, useContext } from "react";
import type { CardInstance, EntryType } from "./types";

export interface MoveCardItemsResult {
  movedCount: number;
  skippedDuplicates: number;
}

export interface MergeContainerCardsResult {
  addedCount: number;
  skippedDuplicates: number;
  sameTitleConflicts: string[];
}

export interface ContainerCardActionsValue {
  /** 当前工作区全部通用容器卡片（供合并弹窗选择来源/目标） */
  containerCards: CardInstance[];
  /** 在两张通用容器卡之间原子批量移动条目 */
  moveCardItems: (
    sourceCardId: string,
    targetCardId: string,
    itemIds: string[],
  ) => MoveCardItemsResult | null;
  /** 按内容类型将一张通用容器卡拆分为多张新通用卡 */
  splitContainerCard: (
    sourceCardId: string,
    selectedTypes: EntryType[],
    removeOriginalWhenEmpty: boolean,
  ) => number;
  /** 将一张或多张通用容器卡安全去重合入目标通用卡 */
  mergeContainerCards: (
    targetCardId: string,
    sourceCardIds: string[],
    keepSources: boolean,
  ) => MergeContainerCardsResult | null;
}

const ContainerCardActionsContext =
  createContext<ContainerCardActionsValue | null>(null);

export const ContainerCardActionsProvider = ContainerCardActionsContext.Provider;

/** 获取通用容器卡片跨卡操作能力（在独立单测未包裹 Provider 时返回 null） */
export function useContainerCardActions(): ContainerCardActionsValue | null {
  return useContext(ContainerCardActionsContext);
}
