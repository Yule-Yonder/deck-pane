import {
  computeGridFrame,
  GAP,
  MIN_STANDARD_CARD_WIDTH,
  PITCH,
  pxToSpan,
  pxToSpanCeil,
  sanitizeSpan,
  snapPxToGridCoord,
  spanToPx,
} from "./layoutTokens";
import type { CardInstance, DesktopRect } from "./types";
import { findSmartSlot, placeWithVerticalExpansion } from "./smartSlot";
import type { SmartRect } from "./smartSlot";
import { migrateLegacyRect } from "./viewportMigration";

/** 切换视口时保留各自的几何档案与卡片原始尺寸；无法安全放置时不产生部分结果。 */
export function switchViewportLayout(
  cards: CardInstance[],
  source: { width: number; height: number },
  target: { width: number; height: number },
  sourcePaneOverride?: number,
  reflowPage?: number,
): CardInstance[] | null {
  if (
    [source.width, source.height, target.width, target.height].some(
      (n) => !Number.isFinite(n) || n <= 0,
    )
  ) {
    return null;
  }
  const sourceKey = `${Math.round(source.width)}x${Math.round(source.height)}`;
  const targetKey = `${Math.round(target.width)}x${Math.round(target.height)}`;
  const targetFrame = computeGridFrame(target);
  const pages = new Map<number, SmartRect[]>();
  const canvasHeights = new Map<number, number>();
  const sourceOrganizer = cards.find(
    (card) => !card.hidden && card.pluginTypeId === "desktop-organizer",
  );
  const sourcePane = sourceOrganizer
    ? sourcePaneOverride && sourcePaneOverride > 0 && sourcePaneOverride < source.width
      ? sourcePaneOverride
      : sourceOrganizer.desktopLayout.xPct * source.width + sourceOrganizer.desktopLayout.width
    : 0;
  const converted = cards.map((card) =>
    card.pluginTypeId === "desktop-organizer"
      ? { ...card.desktopLayout, page: card.desktopLayout.page ?? 0 }
      : migrateLegacyRect(card.desktopLayout, source, sourcePane),
  );
  if (converted.some((rect) => rect === null)) return null;
  const next: Array<CardInstance & { desktopLayoutsByViewport: Record<string, DesktopRect> }> =
    cards.map((card, index) => ({
      ...card,
      desktopLayout: { ...converted[index]! },
      desktopLayoutsByViewport: {
        ...card.desktopLayoutsByViewport,
        [sourceKey]: { ...converted[index]! },
      },
    }));
  const organizer = next.find(
    (card) => !card.hidden && card.pluginTypeId === "desktop-organizer",
  );
  const organizerSaved = organizer?.desktopLayoutsByViewport[targetKey];
  const organizerWidth = organizerSaved?.width ?? organizer?.desktopLayout.width ?? 0;
  const requiredWidth = Math.max(
    MIN_STANDARD_CARD_WIDTH,
    ...next
      .filter((card) => !card.hidden && card !== organizer)
      .map((card) => card.desktopLayout.width),
  );
  const fixedOrganizer =
    Boolean(organizer) &&
    targetFrame.contentWidth >= organizerWidth + GAP + requiredWidth;
  let reservedLeft = 0;
  let rightMinCol = 0;
  if (fixedOrganizer && organizer) {
    const current = organizer.desktopLayout;
    const saved = organizerSaved ?? {
      ...current,
      page: 0,
      col: 0,
      row: 0,
      colSpan: sanitizeSpan(current.colSpan) ?? pxToSpan(current.width),
      rowSpan: sanitizeSpan(current.rowSpan) ?? pxToSpan(current.height),
      xPct: Number((targetFrame.originX / target.width).toFixed(6)),
      yPct: Number((targetFrame.originY / target.height).toFixed(6)),
      canvasY: targetFrame.originY,
    };
    organizer.desktopLayout = { ...saved };
    organizer.desktopLayoutsByViewport[targetKey] = { ...saved };
    // 兼顾已存档整理卡的实际右边缘与栅格列占位，防止偏移整理卡与右栏重叠
    const savedRightWithGap = Math.round(saved.xPct * target.width) + saved.width + GAP;
    const orgColSpan = sanitizeSpan(saved.colSpan) ?? pxToSpanCeil(saved.width);
    reservedLeft = Math.max(savedRightWithGap, targetFrame.originX + orgColSpan * PITCH);
    rightMinCol = Math.max(
      0,
      Math.min(
        targetFrame.cols,
        Math.ceil((Math.round(reservedLeft) - targetFrame.originX) / PITCH),
      ),
    );
  }
  // 已存档的卡片首先还原；缺失档案的卡片随后避让它们。
  for (const card of next) {
    if (fixedOrganizer && card === organizer) continue;
    if (reflowPage !== undefined && (card.desktopLayout.page ?? 0) === reflowPage) continue;
    const saved = card.desktopLayoutsByViewport[targetKey];
    if (!saved) continue;
    card.desktopLayout = { ...saved };
    if (card.hidden) continue;
    const page = saved.page ?? 0;
    const y = saved.canvasY ?? Math.round(saved.yPct * target.height);
    const rect = {
      x: Math.round(saved.xPct * target.width),
      y,
      width: saved.width,
      height: saved.height,
    };
    pages.set(page, [...(pages.get(page) ?? []), rect]);
    canvasHeights.set(
      page,
      Math.max(canvasHeights.get(page) ?? target.height, y + saved.height + targetFrame.originY),
    );
  }
  // 按原布局从上到下、从左到右摆放，避免数组顺序把上方卡片挤到下方。
  const placementOrder = [...next].sort(
    (a, b) =>
      (a.desktopLayout.page ?? 0) - (b.desktopLayout.page ?? 0) ||
      (a.desktopLayout.canvasY ?? a.desktopLayout.yPct * source.height) -
        (b.desktopLayout.canvasY ?? b.desktopLayout.yPct * source.height) ||
      a.desktopLayout.xPct - b.desktopLayout.xPct,
  );
  for (const card of placementOrder) {
    if (fixedOrganizer && card === organizer) continue;
    if (
      card.desktopLayoutsByViewport[targetKey] &&
      (reflowPage === undefined || (card.desktopLayout.page ?? 0) !== reflowPage)
    ) {
      continue;
    }
    const original = card.desktopLayout;
    const page = original.page ?? 0;
    const desired = { width: original.width, height: original.height };
    const occupied = card.hidden ? [] : pages.get(page) ?? [];
    const minX = fixedOrganizer ? targetFrame.originX + rightMinCol * PITCH : targetFrame.originX;
    const maxX = targetFrame.originX + targetFrame.contentWidth - desired.width;
    const sourceX = original.xPct * source.width;
    const projectedX =
      fixedOrganizer && source.width > sourcePane
        ? minX +
          ((sourceX - sourcePane) / (source.width - sourcePane)) * (target.width - minX)
        : original.xPct * target.width;
    const snappedCol = snapPxToGridCoord(
      projectedX,
      targetFrame.originX,
      Math.max(0, targetFrame.cols - pxToSpanCeil(desired.width)),
    );
    const projectedY =
      ((original.canvasY ?? original.yPct * source.height) / source.height) * target.height;
    const snappedRow = Math.max(0, Math.round((projectedY - targetFrame.originY) / PITCH));
    const candX = Math.max(minX, Math.min(maxX, targetFrame.originX + snappedCol * PITCH));
    const candY = targetFrame.originY + snappedRow * PITCH;
    const candidate: SmartRect = {
      x: candX,
      y: candY,
      ...desired,
    };
    const candidateFits =
      maxX >= minX &&
      !occupied.some(
        (other) =>
          candidate.x < other.x + other.width + GAP &&
          candidate.x + candidate.width + GAP > other.x &&
          candidate.y < other.y + other.height + GAP &&
          candidate.y + candidate.height + GAP > other.y,
      );
    // 始终在完整 target 视口 + rightMinCol 坐标系下扫描，彻底消除分栏模式左边距双重扣除
    const slotOpts = fixedOrganizer ? { minCol: rightMinCol } : undefined;
    const upperSlot =
      candidate.y + candidate.height > targetFrame.originY + targetFrame.contentHeight
        ? findSmartSlot(target, occupied, desired, undefined, slotOpts)
        : null;
    const fullUpperSlot =
      upperSlot && upperSlot.width === desired.width && upperSlot.height === desired.height
        ? upperSlot
        : null;
    const result = fullUpperSlot
      ? { slot: fullUpperSlot, canvasHeight: canvasHeights.get(page) ?? target.height }
      : candidateFits
        ? {
            slot: candidate,
            canvasHeight: Math.max(
              canvasHeights.get(page) ?? target.height,
              candidate.y + candidate.height + targetFrame.originY,
            ),
          }
        : placeWithVerticalExpansion(
            { width: target.width, height: canvasHeights.get(page) ?? target.height },
            occupied,
            desired,
            undefined,
            slotOpts,
          );
    if (!result) return null;
    const slot = result.slot;
    const col = Math.max(0, Math.round((slot.x - targetFrame.originX) / PITCH));
    const row = Math.max(0, Math.round((slot.y - targetFrame.originY) / PITCH));
    const colSpan = sanitizeSpan(original.colSpan) ?? pxToSpan(slot.width);
    const rowSpan = sanitizeSpan(original.rowSpan) ?? pxToSpan(slot.height);
    const layout: DesktopRect = {
      ...original,
      page,
      col,
      row,
      colSpan,
      rowSpan,
      xPct: Number((slot.x / target.width).toFixed(6)),
      yPct: Number((slot.y / target.height).toFixed(6)),
      canvasY: slot.y,
      width: slot.width === spanToPx(colSpan) ? spanToPx(colSpan) : slot.width,
      height: slot.height === spanToPx(rowSpan) ? spanToPx(rowSpan) : slot.height,
    };
    card.desktopLayout = layout;
    card.desktopLayoutsByViewport[targetKey] = { ...layout };
    if (!card.hidden) {
      pages.set(page, [...occupied, slot]);
      canvasHeights.set(page, result.canvasHeight);
    }
  }
  return next;
}
