// 通用容器卡片（container）纯函数工具集：类型拆分、去重合并、同名异路径检测与跨卡批量条目拖拽协议
import type { CardInstance, CardItem, EntryType } from "./types";

/** 跨通用卡片批量拖拽条目的自定义 MIME 类型（与外部文件拖放彻底隔离） */
export const CONTAINER_ITEMS_MIME = "application/x-deck-pane-items";

/** 跨卡拖拽载荷结构 */
export interface ContainerItemsDragPayload {
  sourceCardId: string;
  itemIds: string[];
}

/** 条目类型中文展示名 */
export const ENTRY_TYPE_LABELS: Record<EntryType, string> = {
  tool: "工具",
  folder: "目录",
  file: "文件",
  url: "网页",
  note: "随笔",
  vault: "凭据",
};

/** 拆分分组顺序（保持稳定可预期） */
const ENTRY_TYPE_ORDER: EntryType[] = [
  "tool",
  "folder",
  "file",
  "url",
  "note",
  "vault",
];

/** 读取条目对应的本机文件路径（仅 tool / folder / file） */
export function getItemLocalPath(item: CardItem): string | null {
  if (item.type === "tool") {
    const raw = item.toolConfig?.path || item.targetPath || "";
    return raw.trim() || null;
  }
  if (item.type === "folder" || item.type === "file") {
    const raw = item.targetPath || "";
    return raw.trim() || null;
  }
  return null;
}

/** 规范化本地路径用于去重比对（Windows 忽略大小写与斜杠方向差异） */
function normalizePathForDedup(raw: string): string {
  return raw.trim().replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 计算条目的语义去重键（相同 ID 或同类型+同规范化路径/URL/引用视为同一条目；仅标题相同不去重） */
export function itemDedupKey(item: CardItem): string | null {
  if (item.type === "tool") {
    const p = getItemLocalPath(item);
    return p ? `tool:${normalizePathForDedup(p)}` : null;
  }
  if (item.type === "folder" || item.type === "file") {
    const p = getItemLocalPath(item);
    return p ? `${item.type}:${normalizePathForDedup(p)}` : null;
  }
  if (item.type === "url" && item.url?.trim()) {
    return `url:${item.url.trim().toLowerCase()}`;
  }
  if (item.type === "note" && item.noteFile?.trim()) {
    return `note:${item.noteFile.trim().toLowerCase()}`;
  }
  if (item.type === "vault" && item.vaultId?.trim()) {
    return `vault:${item.vaultId.trim()}`;
  }
  return null;
}

/** 按内容类型对条目分组（按固定顺序返回非空分组） */
export function groupItemsByType(
  items: CardItem[],
): Array<{ type: EntryType; label: string; items: CardItem[] }> {
  const buckets = new Map<EntryType, CardItem[]>();
  for (const item of items) {
    const existing = buckets.get(item.type);
    if (existing) {
      existing.push(item);
    } else {
      buckets.set(item.type, [item]);
    }
  }
  return ENTRY_TYPE_ORDER.flatMap((type) => {
    const group = buckets.get(type);
    if (!group || group.length === 0) {
      return [];
    }
    return [{ type, label: ENTRY_TYPE_LABELS[type], items: group }];
  });
}

/** 合并去重结果 */
export interface MergeItemsResult {
  merged: CardItem[];
  addedCount: number;
  skippedDuplicates: number;
  /** 合并后存在“同名但路径/URL 不同”的标题列表（仅提示用户，不静默丢弃） */
  sameTitleConflicts: string[];
}

/** 将源条目安全合入基础条目列表：仅按 ID 或同类型+同目标去重，保留同名异目标条目 */
export function mergeUniqueCardItems(
  baseItems: CardItem[],
  incomingItems: CardItem[],
): MergeItemsResult {
  const seenIds = new Set<string>();
  const seenKeys = new Set<string>();
  for (const item of baseItems) {
    seenIds.add(item.id);
    const key = itemDedupKey(item);
    if (key) {
      seenKeys.add(key);
    }
  }

  const merged = [...baseItems];
  let addedCount = 0;
  let skippedDuplicates = 0;

  for (const item of incomingItems) {
    const key = itemDedupKey(item);
    if (seenIds.has(item.id) || (key && seenKeys.has(key))) {
      skippedDuplicates += 1;
      continue;
    }
    seenIds.add(item.id);
    if (key) {
      seenKeys.add(key);
    }
    merged.push(item);
    addedCount += 1;
  }

  const titleTargets = new Map<string, Set<string>>();
  for (const item of merged) {
    const normTitle = item.title.trim().toLowerCase();
    if (!normTitle) {
      continue;
    }
    const targetKey = itemDedupKey(item) ?? item.id;
    const set = titleTargets.get(normTitle) ?? new Set<string>();
    set.add(targetKey);
    titleTargets.set(normTitle, set);
  }
  const sameTitleConflicts: string[] = [];
  const emitted = new Set<string>();
  for (const item of merged) {
    const normTitle = item.title.trim().toLowerCase();
    const set = titleTargets.get(normTitle);
    if (set && set.size > 1 && !emitted.has(normTitle)) {
      emitted.add(normTitle);
      sameTitleConflicts.push(item.title.trim());
    }
  }

  return { merged, addedCount, skippedDuplicates, sameTitleConflicts };
}

/** 序列化跨通用卡条目拖拽载荷 */
export function serializeContainerItemsDrag(
  sourceCardId: string,
  itemIds: string[],
): string {
  const payload: ContainerItemsDragPayload = { sourceCardId, itemIds };
  return JSON.stringify(payload);
}

/** 反序列化并校验跨通用卡条目拖拽载荷 */
export function parseContainerItemsDrag(
  raw: string | null | undefined,
): ContainerItemsDragPayload | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as Partial<ContainerItemsDragPayload>;
    if (
      typeof parsed?.sourceCardId !== "string" ||
      !parsed.sourceCardId ||
      !Array.isArray(parsed.itemIds)
    ) {
      return null;
    }
    const itemIds = parsed.itemIds.filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    if (itemIds.length === 0) {
      return null;
    }
    return { sourceCardId: parsed.sourceCardId, itemIds };
  } catch {
    return null;
  }
}

/** 原子计算批量移动条目后的卡片列表（仅允许 container → container，目标去重后保留未移入的源项） */
export function applyMoveCardItems(
  cards: CardInstance[],
  sourceCardId: string,
  targetCardId: string,
  itemIds: string[],
): {
  nextCards: CardInstance[];
  movedCount: number;
  skippedDuplicates: number;
} | null {
  if (sourceCardId === targetCardId || itemIds.length === 0) {
    return null;
  }
  const source = cards.find((c) => c.id === sourceCardId && c.kind === "container");
  const target = cards.find((c) => c.id === targetCardId && c.kind === "container");
  if (!source || !target) {
    return null;
  }
  const moveSet = new Set(itemIds);
  const movingItems = source.items.filter((item) => moveSet.has(item.id));
  if (movingItems.length === 0) {
    return null;
  }
  const mergeRes = mergeUniqueCardItems(target.items, movingItems);
  const remainingSourceItems = source.items.filter((item) => !moveSet.has(item.id));

  const nextCards = cards.map((card) => {
    if (card.id === sourceCardId) {
      return { ...card, items: remainingSourceItems };
    }
    if (card.id === targetCardId) {
      return { ...card, items: mergeRes.merged };
    }
    return card;
  });

  return {
    nextCards,
    movedCount: mergeRes.addedCount,
    skippedDuplicates: mergeRes.skippedDuplicates,
  };
}
