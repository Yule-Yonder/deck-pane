import {
  computeGridFrame,
  fitSpanInGrid,
  GAP,
  markSpanOccupied,
  PITCH,
  pxToSpanCeil,
  resolveSafeInsets,
  type SafeInsets,
} from "./layoutTokens";

export interface SmartRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface FindSmartSlotOptions {
  /** 扫描方向：默认 ltr（左上优先），支持 rtl 与 rtl-spine */
  order?: "ltr" | "rtl" | "rtl-spine";
  /** 在完整视口 GridFrame 内限制最小可用列（避免扣除左栏后二次扣左边距） */
  minCol?: number;
  /** 在完整视口 GridFrame 内限制最大可用列（开区间，默认 frame.cols） */
  maxColExclusive?: number;
  /** 左侧保留像素宽度（未传 minCol 时自动换算为安全列下界） */
  reservedLeftPx?: number;
}

/** 优先补现有空位；空间不足时按 PITCH 延伸同一页画布，宽度不足则明确失败（绝不缩小尺寸）。 */
export function placeWithVerticalExpansion(
  viewport: { width: number; height: number },
  occupied: SmartRect[],
  desired: { width: number; height: number },
  safeInsets?: SafeInsets,
  options?: FindSmartSlotOptions,
): { slot: SmartRect; canvasHeight: number } | null {
  const existing = findSmartSlot(viewport, occupied, desired, safeInsets, options);
  if (existing) return { slot: existing, canvasHeight: viewport.height };

  if (
    [viewport.width, viewport.height, desired.width, desired.height].some(
      (value) => !Number.isFinite(value) || value <= 0,
    ) ||
    occupied.some(
      (rect) =>
        [rect.x, rect.y, rect.width, rect.height].some((value) => !Number.isFinite(value)) ||
        rect.width <= 0 ||
        rect.height <= 0,
    )
  ) {
    return null;
  }

  const insets = resolveSafeInsets(safeInsets);
  if (viewport.width - insets.left - insets.right < desired.width) {
    return null;
  }

  const bottom = Math.max(insets.top, ...occupied.map((r) => r.y + r.height + GAP));
  const desiredGridHeight = pxToSpanCeil(desired.height) * PITCH;
  // 显式计入 insets.bottom 与额外 PITCH 余量（吸收居中对称 originY 偏移），确保扩展后纵向必定可容纳
  const expandedHeight =
    Math.ceil((bottom + desiredGridHeight + insets.bottom + PITCH) / PITCH) * PITCH;
  const canvasHeight = Math.max(viewport.height, expandedHeight);
  const slot = findSmartSlot(
    { ...viewport, height: canvasHeight },
    occupied,
    desired,
    safeInsets,
    options,
  );
  return slot ? { slot, canvasHeight } : null;
}

/**
 * 在已知画布内寻找完整容纳 desired 的节距栅格空位：
 * - 严格保留 desired.width / desired.height，绝不降级缩小卡片；
 * - 任意空位与已占用矩形间距 >= GAP，坐标严格对齐 origin + k * PITCH；
 * - 支持 order: "ltr"（默认左上优先）与 "rtl" / "rtl-spine"（右侧脊线优先），
 *   并支持在完整视口内通过 minCol / reservedLeftPx 避让左栏而不二次扣除左边距；
 * - 放不下返回 null。
 */
export function findSmartSlot(
  viewport: { width: number; height: number },
  occupied: SmartRect[],
  desired: { width: number; height: number },
  safeInsets?: SafeInsets,
  orderOrOptions: "ltr" | "rtl" | "rtl-spine" | FindSmartSlotOptions = "ltr",
): SmartRect | null {
  if (
    [viewport.width, viewport.height, desired.width, desired.height].some(
      (value) => !Number.isFinite(value) || value <= 0,
    ) ||
    occupied.some(
      (rect) =>
        [rect.x, rect.y, rect.width, rect.height].some((value) => !Number.isFinite(value)) ||
        rect.width <= 0 ||
        rect.height <= 0,
    )
  ) {
    return null;
  }

  const insets = resolveSafeInsets(safeInsets);
  // 校验原始视口真实可用宽高，防止极窄/极矮视口被 computeGridFrame 强行抬升至 320×240 后产出越界槽位
  if (
    viewport.width - insets.left - insets.right < desired.width ||
    viewport.height - insets.top - insets.bottom < desired.height
  ) {
    return null;
  }

  const frame = computeGridFrame(viewport, insets);
  const opts: FindSmartSlotOptions =
    typeof orderOrOptions === "string" ? { order: orderOrOptions } : orderOrOptions;
  const order = opts.order ?? "ltr";
  const minCol =
    opts.minCol !== undefined && Number.isFinite(opts.minCol)
      ? Math.max(0, Math.min(frame.cols, Math.floor(opts.minCol)))
      : opts.reservedLeftPx !== undefined &&
          Number.isFinite(opts.reservedLeftPx) &&
          opts.reservedLeftPx > 0
        ? Math.max(
            0,
            Math.min(
              frame.cols,
              Math.ceil((Math.round(opts.reservedLeftPx) - frame.originX) / PITCH),
            ),
          )
        : 0;
  const maxColExclusive =
    opts.maxColExclusive !== undefined && Number.isFinite(opts.maxColExclusive)
      ? Math.max(minCol, Math.min(frame.cols, Math.floor(opts.maxColExclusive)))
      : frame.cols;

  const colSpan = pxToSpanCeil(desired.width);
  const rowSpan = pxToSpanCeil(desired.height);
  if (colSpan > maxColExclusive - minCol || rowSpan > frame.rows) {
    return null;
  }

  const occ = new Uint8Array(frame.cols * frame.rows);
  for (const rect of occupied) {
    // 映射到栅格占用区间（含 GAP 保护，先对坐标取整避免 6 位小数精度多占 1 列）
    const startCol = Math.max(
      0,
      Math.floor((Math.round(rect.x) - frame.originX) / PITCH),
    );
    const endCol = Math.min(
      frame.cols,
      Math.ceil((Math.round(rect.x + rect.width) + GAP - frame.originX) / PITCH),
    );
    const startRow = Math.max(
      0,
      Math.floor((Math.round(rect.y) - frame.originY) / PITCH),
    );
    const endRow = Math.min(
      frame.rows,
      Math.ceil((Math.round(rect.y + rect.height) + GAP - frame.originY) / PITCH),
    );
    if (endCol > startCol && endRow > startRow) {
      markSpanOccupied(
        occ,
        frame.cols,
        startCol,
        startRow,
        endCol - startCol,
        endRow - startRow,
        frame.rows,
      );
    }
  }

  const hit = fitSpanInGrid(occ, frame.cols, frame.rows, colSpan, rowSpan, {
    order,
    minCol,
    maxColExclusive,
  });
  if (!hit) {
    return null;
  }
  return {
    x: frame.originX + hit.col * PITCH,
    y: frame.originY + hit.row * PITCH,
    width: desired.width,
    height: desired.height,
  };
}
