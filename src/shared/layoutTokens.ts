// 全局统一布局令牌与节距栅格（Pitch Grid）几何核心
// 所有自动布局、拖拽/缩放吸附、空位查找与分辨率迁移必须从此处取值，禁止散落硬编码间距或边距。
import type { CardInstance, DesktopRect } from "./types";

/** 判断卡片当前是否应在边缘抽屉中显示（桌面快捷整理卡默认不在抽屉中显示） */
export function isCardShownInDrawer(
  card: Pick<CardInstance, "hiddenInDrawer" | "pluginTypeId">,
): boolean {
  return !(card.hiddenInDrawer ?? card.pluginTypeId === "desktop-organizer");
}

/** 卡片间唯一安全间距（px） */
export const GAP = 16;

/** 栅格基础单元（px） */
export const CELL = 16;

/** 栅格坐标节距（px）：坐标步进 = CELL + GAP = 32px，确保任意相邻卡片间隙恒为 GAP */
export const PITCH = CELL + GAP;

/** 屏幕四边最小安全边距（px）；实际边距通过内容区居中计算，且始终 >= MARGIN_MIN */
export const MARGIN_MIN = 24;

/** 底部安全区最小高度（px），与最小边距保持一致 */
export const PAGE_BAR_RESERVE_PX = MARGIN_MIN;

/** 默认标准卡片最小宽/高（严格符合 n * PITCH - GAP：7*32-16=208, 6*32-16=176） */
export const MIN_STANDARD_CARD_WIDTH = 7 * PITCH - GAP; // 208
export const MIN_STANDARD_CARD_HEIGHT = 6 * PITCH - GAP; // 176

/** 最小可接受尺寸（紧凑胶囊/异形贴纸等）：至少 2 个节距（48px） */
export const MIN_COMPACT_SPAN = 2; // 48px
export const MIN_COMPACT_SIZE = MIN_COMPACT_SPAN * PITCH - GAP; // 48

/** 视口与安全边距防御上限，防止异常 Infinity 或超大输入导致矩阵分配崩溃 */
const MAX_VIEWPORT_DIM = 32768;

export interface SafeInsets {
  top?: number;
  bottom?: number;
  left?: number;
  right?: number;
}

function sanitizeInset(value: unknown): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return MARGIN_MIN;
  }
  return Math.min(MAX_VIEWPORT_DIM, Math.max(MARGIN_MIN, Math.round(value)));
}

/** 统一解析四边最小安全边距（默认四边均为 MARGIN_MIN = 24px，非法值自动兜底） */
export function resolveSafeInsets(safeInsets?: SafeInsets): Required<SafeInsets> {
  return {
    top: sanitizeInset(safeInsets?.top),
    bottom: sanitizeInset(safeInsets?.bottom),
    left: sanitizeInset(safeInsets?.left),
    right: sanitizeInset(safeInsets?.right),
  };
}

/** 仅接受合法正整数栅格跨度，过滤 NaN / Infinity / 0 / 负数 / 小数等脏存档字段 */
export function sanitizeSpan(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value >= 1
    ? value
    : undefined;
}

/** 将像素尺寸换算为最近的栅格跨度（span >= 1） */
export function pxToSpan(px: number, minSpan = 1): number {
  const safeMin = Math.max(1, Number.isFinite(minSpan) ? Math.floor(minSpan) : 1);
  if (!Number.isFinite(px) || px <= 0) return safeMin;
  return Math.max(safeMin, Math.round((px + GAP) / PITCH));
}

/** 将像素尺寸向上取整换算为栅格跨度（用于保留非对齐原尺寸占位，确保相邻间距不跌破 GAP） */
export function pxToSpanCeil(px: number, minSpan = 1): number {
  const safeMin = Math.max(1, Number.isFinite(minSpan) ? Math.floor(minSpan) : 1);
  if (!Number.isFinite(px) || px <= 0) return safeMin;
  return Math.max(safeMin, Math.ceil((px + GAP) / PITCH));
}

/** 将栅格跨度换算为严格对齐的像素尺寸：span * PITCH - GAP */
export function spanToPx(span: number): number {
  const safeSpan = Number.isFinite(span) ? Math.max(1, Math.round(span)) : 1;
  return safeSpan * PITCH - GAP;
}

/** 将像素尺寸吸附到最近的 n * PITCH - GAP（保证相邻卡片间距恒为 GAP） */
export function snapSize(px: number, minPx = MIN_COMPACT_SIZE): number {
  const minSpan = pxToSpan(minPx, 1);
  return spanToPx(pxToSpan(px, minSpan));
}

/** 判断一个像素尺寸是否已经严格对齐到 n * PITCH - GAP */
export function isAlignedSize(px: number): boolean {
  return Number.isInteger(px) && px >= CELL && (px + GAP) % PITCH === 0;
}

export interface GridFrame {
  /** 可用总列数 */
  cols: number;
  /** 可用总行数 */
  rows: number;
  /** 居中对称后的内容区左起点（整数像素） */
  originX: number;
  /** 居中对称后的内容区顶起点（整数像素） */
  originY: number;
  /** 内容区精确总宽度 = cols * PITCH - GAP */
  contentWidth: number;
  /** 内容区精确总高度 = rows * PITCH - GAP */
  contentHeight: number;
  /** 视口宽高（整数像素） */
  viewportWidth: number;
  viewportHeight: number;
  /** 解析后的最小安全边距 */
  insets: Required<SafeInsets>;
}

/**
 * 计算当前视口下的居中对称节距栅格框：
 * - 左右边距对称（误差 <= 1px，当余数为奇数时）
 * - 上下边距对称（误差 <= 1px）
 * - 内容区内所有栅格点坐标为整数像素：x = originX + col * PITCH, y = originY + row * PITCH
 */
export function computeGridFrame(
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
): GridFrame {
  const rawW = Number.isFinite(vp.width) ? Math.round(vp.width) : 320;
  const rawH = Number.isFinite(vp.height) ? Math.round(vp.height) : 240;
  const viewportWidth = Math.min(MAX_VIEWPORT_DIM, Math.max(320, rawW));
  const viewportHeight = Math.min(MAX_VIEWPORT_DIM, Math.max(240, rawH));
  const insets = resolveSafeInsets(safeInsets);
  const usableW = Math.max(CELL, viewportWidth - insets.left - insets.right);
  const usableH = Math.max(CELL, viewportHeight - insets.top - insets.bottom);
  const cols = Math.max(1, Math.floor((usableW + GAP) / PITCH));
  const rows = Math.max(1, Math.floor((usableH + GAP) / PITCH));
  const contentWidth = cols * PITCH - GAP;
  const contentHeight = rows * PITCH - GAP;
  const originX = insets.left + Math.floor((usableW - contentWidth) / 2);
  const originY = insets.top + Math.floor((usableH - contentHeight) / 2);

  return {
    cols,
    rows,
    originX,
    originY,
    contentWidth,
    contentHeight,
    viewportWidth,
    viewportHeight,
    insets,
  };
}

/** 将相对 origin 的像素坐标吸附到最近的栅格索引 */
export function snapPxToGridCoord(px: number, origin: number, maxIndex: number): number {
  const idx = Math.round((px - origin) / PITCH);
  return Math.max(0, Math.min(Math.max(0, maxIndex), idx));
}

/** 根据栅格坐标构造同时包含整数栅格字段与兼容比例字段的 DesktopRect */
export function buildGridDesktopRect(
  base: DesktopRect,
  frame: GridFrame,
  grid: {
    page: number;
    col: number;
    row: number;
    colSpan: number;
    rowSpan: number;
  },
): DesktopRect {
  const width = spanToPx(grid.colSpan);
  const height = spanToPx(grid.rowSpan);
  const x = frame.originX + grid.col * PITCH;
  const y = frame.originY + grid.row * PITCH;
  return {
    ...base,
    page: grid.page,
    col: grid.col,
    row: grid.row,
    colSpan: grid.colSpan,
    rowSpan: grid.rowSpan,
    xPct: Number((x / frame.viewportWidth).toFixed(6)),
    yPct: Number((y / frame.viewportHeight).toFixed(6)),
    canvasY: y,
    width,
    height,
  };
}

/**
 * 栅格占用矩阵上的统一首次适配（First-Fit）装箱器：
 * - 严格按原始 (colSpan, rowSpan) 查找完整空位，绝不缩小卡片尺寸；
 * - 支持 ltr（从左到右）与 rtl（从右到左，用于贴边右脊线）两种扫描方向；
 * - 支持限定扫描列区间 [minCol, maxColExclusive)（用于右栏避让左侧整理卡）。
 */
export function fitSpanInGrid(
  occ: Uint8Array,
  cols: number,
  rows: number,
  colSpan: number,
  rowSpan: number,
  options?: {
    order?: "ltr" | "rtl" | "rtl-spine";
    minCol?: number;
    maxColExclusive?: number;
  },
): { col: number; row: number } | null {
  const minCol = Math.max(0, options?.minCol ?? 0);
  const maxColEx = Math.min(cols, options?.maxColExclusive ?? cols);
  if (colSpan <= 0 || rowSpan <= 0 || colSpan > maxColEx - minCol || rowSpan > rows) {
    return null;
  }
  const order = options?.order ?? "ltr";
  const maxRow = rows - rowSpan;
  const maxCol = maxColEx - colSpan;

  if (order === "rtl-spine") {
    // 列优先从最右脊线向下查找，保护中央视野不被侵占
    for (let col = maxCol; col >= minCol; col -= 1) {
      for (let row = 0; row <= maxRow; row += 1) {
        if (isSpanFree(occ, cols, col, row, colSpan, rowSpan)) {
          return { col, row };
        }
      }
    }
    return null;
  }

  for (let row = 0; row <= maxRow; row += 1) {
    if (order === "rtl") {
      for (let col = maxCol; col >= minCol; col -= 1) {
        if (isSpanFree(occ, cols, col, row, colSpan, rowSpan)) {
          return { col, row };
        }
      }
    } else {
      for (let col = minCol; col <= maxCol; col += 1) {
        if (isSpanFree(occ, cols, col, row, colSpan, rowSpan)) {
          return { col, row };
        }
      }
    }
  }
  return null;
}

/** 检测矩阵中 [col, col+colSpan) × [row, row+rowSpan) 是否全部空闲；越界直接返回 false */
export function isSpanFree(
  occ: Uint8Array,
  cols: number,
  col: number,
  row: number,
  colSpan: number,
  rowSpan: number,
  rows?: number,
): boolean {
  if (
    !Number.isFinite(cols) ||
    cols <= 0 ||
    !Number.isFinite(col) ||
    !Number.isFinite(row) ||
    !Number.isFinite(colSpan) ||
    !Number.isFinite(rowSpan) ||
    colSpan <= 0 ||
    rowSpan <= 0
  ) {
    return false;
  }
  const totalRows =
    rows !== undefined && Number.isFinite(rows) && rows >= 0
      ? Math.min(Math.floor(rows), Math.floor(occ.length / cols))
      : Math.floor(occ.length / cols);
  if (col < 0 || row < 0 || col + colSpan > cols || row + rowSpan > totalRows) {
    return false;
  }
  for (let r = row; r < row + rowSpan; r += 1) {
    const rowOffset = r * cols;
    for (let c = col; c < col + colSpan; c += 1) {
      if (occ[rowOffset + c] !== 0) {
        return false;
      }
    }
  }
  return true;
}

/** 在矩阵中标记 [col, col+colSpan) × [row, row+rowSpan) 为已占用（严格裁剪边界，防止行回绕污染） */
export function markSpanOccupied(
  occ: Uint8Array,
  cols: number,
  col: number,
  row: number,
  colSpan: number,
  rowSpan: number,
  rows?: number,
): void {
  if (
    !Number.isFinite(cols) ||
    cols <= 0 ||
    !Number.isFinite(col) ||
    !Number.isFinite(row) ||
    !Number.isFinite(colSpan) ||
    !Number.isFinite(rowSpan) ||
    colSpan <= 0 ||
    rowSpan <= 0
  ) {
    return;
  }
  const totalRows =
    rows !== undefined && Number.isFinite(rows) && rows >= 0
      ? Math.min(Math.floor(rows), Math.floor(occ.length / cols))
      : Math.floor(occ.length / cols);
  const rStart = Math.max(0, Math.floor(row));
  const rEnd = Math.min(totalRows, Math.ceil(row + rowSpan));
  const cStart = Math.max(0, Math.floor(col));
  const cEnd = Math.min(cols, Math.ceil(col + colSpan));
  if (rStart >= rEnd || cStart >= cEnd) {
    return;
  }
  for (let r = rStart; r < rEnd; r += 1) {
    const rowOffset = r * cols;
    for (let c = cStart; c < cEnd; c += 1) {
      occ[rowOffset + c] = 1;
    }
  }
}

/**
 * 一次性旧尺寸迁移：将卡片当前宽高吸附到最近的 n * PITCH - GAP，并补齐 colSpan/rowSpan。
 * 已经严格对齐且拥有 colSpan/rowSpan 的卡片原样返回（零副作用）。
 */
export function migrateCardsToPitchGrid(
  cards: readonly CardInstance[],
): { cards: CardInstance[]; changed: boolean } {
  let changed = false;
  const next = cards.map((card) => {
    const dl = card.desktopLayout;
    const targetColSpan = sanitizeSpan(dl.colSpan) ?? pxToSpan(dl.width || 304, MIN_COMPACT_SPAN);
    const targetRowSpan = sanitizeSpan(dl.rowSpan) ?? pxToSpan(dl.height || 240, MIN_COMPACT_SPAN);
    const targetW = spanToPx(targetColSpan);
    const targetH = spanToPx(targetRowSpan);

    const needsRectUpdate =
      dl.width !== targetW ||
      dl.height !== targetH ||
      dl.colSpan !== targetColSpan ||
      dl.rowSpan !== targetRowSpan;

    let byVpChanged = false;
    let nextByVp = card.desktopLayoutsByViewport;
    if (card.desktopLayoutsByViewport) {
      const updatedMap: Record<string, DesktopRect> = {};
      for (const [vpKey, rect] of Object.entries(card.desktopLayoutsByViewport)) {
        const cs = sanitizeSpan(rect.colSpan) ?? pxToSpan(rect.width || targetW, MIN_COMPACT_SPAN);
        const rs = sanitizeSpan(rect.rowSpan) ?? pxToSpan(rect.height || targetH, MIN_COMPACT_SPAN);
        const rw = spanToPx(cs);
        const rh = spanToPx(rs);
        if (rect.width !== rw || rect.height !== rh || rect.colSpan !== cs || rect.rowSpan !== rs) {
          byVpChanged = true;
          updatedMap[vpKey] = { ...rect, width: rw, height: rh, colSpan: cs, rowSpan: rs };
        } else {
          updatedMap[vpKey] = rect;
        }
      }
      if (byVpChanged) {
        nextByVp = updatedMap;
      }
    }

    if (!needsRectUpdate && !byVpChanged) {
      return card;
    }
    changed = true;
    return {
      ...card,
      desktopLayout: needsRectUpdate
        ? { ...dl, width: targetW, height: targetH, colSpan: targetColSpan, rowSpan: targetRowSpan }
        : dl,
      ...(nextByVp ? { desktopLayoutsByViewport: nextByVp } : {}),
    };
  });
  return { cards: next, changed };
}
