// 桌面/抽屉双模布局引擎
import {
  computeGridFrame,
  GAP,
  PITCH,
  resolveSafeInsets,
  spanToPx,
  type SafeInsets,
} from "./layoutTokens";
import type { CardInstance, DesktopRect } from "./types";

export { resolveSafeInsets, type SafeInsets };

interface PixelRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ViewportSize {
  width: number;
  height: number;
}

/** 将比例坐标转换为整数像素矩形 */
function toPixelRect(rect: DesktopRect, vp: ViewportSize): PixelRect {
  return {
    x: Math.round(rect.xPct * vp.width),
    y: Math.round(rect.canvasY ?? rect.yPct * vp.height),
    w: rect.width,
    h: rect.height,
  };
}

/** 判断两个像素矩形在保留安全间距时是否发生重叠 */
function intersects(a: PixelRect, b: PixelRect, gap: number): boolean {
  return (
    a.x < b.x + b.w + gap &&
    a.x + a.w + gap > b.x &&
    a.y < b.y + b.h + gap &&
    a.y + a.h + gap > b.y
  );
}

/** 判断两个桌面卡片矩形在保留安全间距时是否重叠 */
export function desktopRectsOverlap(
  a: DesktopRect,
  b: DesktopRect,
  vp: ViewportSize,
  gap = GAP,
): boolean {
  if (a.page !== undefined && b.page !== undefined && a.page !== b.page) return false;
  return intersects(toPixelRect(a, vp), toPixelRect(b, vp), gap);
}

export interface SlotBounds {
  minX?: number;
  maxRight?: number;
  page?: number;
  legacyPageWidth?: number;
  paneLeft?: number;
  safeInsets?: SafeInsets;
}

/** 从指定区间右侧向左侧扫描不重叠的桌面空位（严格对齐节距栅格 PITCH 与间距 GAP，不改变尺寸） */
export function findEmptyDesktopSlot(
  existingCards: CardInstance[],
  desiredSize: { width: number; height: number },
  vp: ViewportSize,
  bounds?: SlotBounds,
): DesktopRect {
  const frame = computeGridFrame(vp, bounds?.safeInsets);
  const safeVp: ViewportSize = {
    width: frame.viewportWidth,
    height: frame.viewportHeight,
  };
  const desiredW =
    Number.isFinite(desiredSize.width) && desiredSize.width > 0
      ? desiredSize.width
      : spanToPx(8);
  const desiredH =
    Number.isFinite(desiredSize.height) && desiredSize.height > 0
      ? desiredSize.height
      : spanToPx(7);

  const occupied = existingCards
    .filter((c) => !c.hidden)
    .map((c) => toPixelRect(c.desktopLayout, safeVp))
    .filter(
      (rect) =>
        Number.isFinite(rect.x) &&
        Number.isFinite(rect.y) &&
        Number.isFinite(rect.w) &&
        Number.isFinite(rect.h) &&
        rect.w > 0 &&
        rect.h > 0,
    );

  // 先对 minX 取整再算列下界，避免 xPct 6 位小数还原产生 0.0002px 舍入误差导致多缩 1 列；
  // 当显式传入跨页 SlotBounds（如第 2 页 minX >= vp.width）时保留其真实列区间，不被单页宽截断
  const hasExplicitMinX = bounds?.minX !== undefined && Number.isFinite(bounds.minX);
  const hasExplicitMaxRight =
    bounds?.maxRight !== undefined && Number.isFinite(bounds.maxRight);
  const minCol = hasExplicitMinX
    ? Math.max(0, Math.ceil((Math.round(bounds!.minX!) - frame.originX) / PITCH))
    : 0;
  const maxRight = hasExplicitMaxRight
    ? Math.min(bounds!.maxRight!, frame.originX + 32768)
    : frame.originX + frame.contentWidth;
  const maxCol = Math.max(
    minCol,
    Math.floor((maxRight - desiredW - frame.originX) / PITCH),
  );
  const maxRow = Math.max(
    0,
    Math.floor((frame.contentHeight - desiredH) / PITCH),
  );

  for (let col = maxCol; col >= minCol; col -= 1) {
    const x = frame.originX + col * PITCH;
    for (let row = 0; row <= maxRow; row += 1) {
      const y = frame.originY + row * PITCH;
      const candidate: PixelRect = {
        x,
        y,
        w: desiredW,
        h: desiredH,
      };
      if (!occupied.some((rect) => intersects(candidate, rect, GAP))) {
        return {
          col,
          row,
          xPct: Number((x / frame.viewportWidth).toFixed(6)),
          yPct: Number((y / frame.viewportHeight).toFixed(6)),
          canvasY: y,
          width: desiredW,
          height: desiredH,
        };
      }
    }
  }

  // 兜底返回扫描区左上角栅格点（如当前页右栏起点），不落入左栏固定区
  const fallbackX = frame.originX + minCol * PITCH;
  return {
    col: minCol,
    row: 0,
    xPct: Number((fallbackX / frame.viewportWidth).toFixed(6)),
    yPct: Number((frame.originY / frame.viewportHeight).toFixed(6)),
    canvasY: frame.originY,
    width: desiredW,
    height: desiredH,
  };
}

/** 删除卡片时保留剩余卡片桌面原位，仅重新压缩抽屉顺序索引 */
export function removeCardWithoutReflow(
  cards: CardInstance[],
  cardId: string,
): CardInstance[] {
  const filtered = cards.filter((c) => c.id !== cardId);
  const byDrawer = [...filtered].sort((a, b) => a.drawerOrder - b.drawerOrder);
  const orderMap = new Map(byDrawer.map((c, idx) => [c.id, idx]));

  return filtered.map((c) => ({
    ...c,
    drawerOrder: orderMap.get(c.id) ?? 0,
  }));
}

/** 仅调整抽屉顺序索引，不改变卡片桌面坐标 */
export function reorderDrawerCards(
  cards: CardInstance[],
  fromId: string,
  toId: string,
): CardInstance[] {
  const sorted = [...cards].sort((a, b) => a.drawerOrder - b.drawerOrder);
  const fromIdx = sorted.findIndex((c) => c.id === fromId);
  const toIdx = sorted.findIndex((c) => c.id === toId);

  if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) {
    return cards;
  }

  const [moved] = sorted.splice(fromIdx, 1);
  sorted.splice(toIdx, 0, moved);
  const orderMap = new Map(sorted.map((c, idx) => [c.id, idx]));

  return cards.map((c) => ({
    ...c,
    drawerOrder: orderMap.get(c.id) ?? c.drawerOrder,
  }));
}

/** 将可见桌面卡片依次对齐到不重叠的网格空位，隐藏卡片保持原位，不改变尺寸 */
export function autoAlignDesktopCards(
  cards: CardInstance[],
  vp: ViewportSize,
): CardInstance[] {
  const placed: CardInstance[] = [];

  for (const card of cards) {
    if (card.hidden) {
      placed.push(card);
      continue;
    }

    const slot = findEmptyDesktopSlot(
      placed,
      {
        width: card.desktopLayout.width,
        height: card.desktopLayout.height,
      },
      vp,
    );

    placed.push({
      ...card,
      desktopLayout: {
        ...card.desktopLayout,
        ...slot,
      },
    });
  }

  return placed;
}
