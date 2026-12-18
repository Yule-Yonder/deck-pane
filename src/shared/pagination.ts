// 视口翻页几何：页数 / 整页平移偏移 / 骑缝吸附 / 抽屉分页切片 / 统一节距栅格多页装箱与主题推荐布局
import {
  buildGridDesktopRect,
  computeGridFrame,
  fitSpanInGrid,
  isSpanFree,
  MARGIN_MIN,
  markSpanOccupied,
  MIN_COMPACT_SPAN,
  PAGE_BAR_RESERVE_PX,
  PITCH,
  pxToSpan,
  pxToSpanCeil,
  resolveSafeInsets,
  sanitizeSpan,
  spanToPx,
  type SafeInsets,
} from "./layoutTokens";
import { findSmartSlot, type SmartRect } from "./smartSlot";
import type { ThemePlacementSpec } from "./ipc";
import type { ResolvedThemeAppearance } from "./themeEngine";
import type { CardInstance } from "./types";

export { PAGE_BAR_RESERVE_PX };

/** 桌面最大页数上限 */
export const MAX_DESKTOP_PAGES = 4;

/** 骑缝吸附容差：卡片中心点距页缝小于该值时推离页缝 */
const SNAP_TOLERANCE_PX = 24;

export interface PageLayoutInput {
  /** 左栏固定区右边界（无桌面整理卡时为 0） */
  paneLeftPx: number;
  /** 右侧视口右边界（即工作区宽度） */
  paneRightPx: number;
  /** 单页页宽；传 0 时回退为左右视口宽度 */
  pageWidthPx: number;
  /** 所有可见卡片的最大右边界（全屏坐标） */
  contentRightPx: number;
}

export interface PageLayout {
  /** 页数，至少 1 页 */
  pageCount: number;
  /** 指定页的横向平移偏移（负值向左） */
  offsetFor: (page: number) => number;
}

/** 计算右侧视口页数与每页平移偏移（卡片坐标不变，仅视图平移） */
export function pageLayout(input: PageLayoutInput): PageLayout {
  const { paneLeftPx, paneRightPx, contentRightPx } = input;
  const pageWidthPx = Math.max(
    1,
    input.pageWidthPx || paneRightPx - paneLeftPx,
  );
  const contentWidth = Math.max(0, contentRightPx - paneLeftPx);
  const pageCount = Math.max(1, Math.ceil(contentWidth / pageWidthPx));
  return {
    pageCount,
    offsetFor: (page: number) => {
      const clamped = Math.min(
        Math.max(0, Number.isFinite(page) ? Math.floor(page) : 0),
        pageCount - 1,
      );
      // 避免 -0：toBe(0) 按 Object.is 比较会判为不等
      return clamped === 0 ? 0 : -clamped * pageWidthPx;
    },
  };
}

/**
 * 骑缝吸附：卡片中心点落在页缝 ±tolerance 内时，向它原本所在的一侧推开，
 * 保证结果与最近页缝的距离大于容差，卡片不会半张骑在页缝上。
 */
export function splitterSnap(
  centerX: number,
  pageWidthPx: number,
  tolerancePx = SNAP_TOLERANCE_PX,
): number {
  if (!(pageWidthPx > 0)) {
    return centerX;
  }
  const seam = Math.round(centerX / pageWidthPx) * pageWidthPx;
  if (Math.abs(centerX - seam) > tolerancePx) {
    return centerX;
  }
  return centerX < seam ? seam - tolerancePx - 1 : seam + tolerancePx + 1;
}

export interface PagedSlice<T> {
  /** 总页数，至少 1 页 */
  pageCount: number;
  /** 夹取到有效区间后的当前页 */
  page: number;
  /** 当前页包含的条目 */
  items: T[];
}

/** 抽屉等流式布局的分页切片：按固定容量切分并夹取越界页码 */
export function paginateItems<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): PagedSlice<T> {
  const size = Math.max(1, Math.floor(pageSize) || 1);
  const pageCount = Math.max(1, Math.ceil(items.length / size));
  const requested = Number.isFinite(page) ? Math.floor(page) : 0;
  const current = Math.min(Math.max(0, requested), pageCount - 1);
  return {
    pageCount,
    page: current,
    items: items.slice(current * size, current * size + size),
  };
}

/** 统一解析卡片归属页码（优先显式 page，旧数据按横向页宽换算；自动防御非有限脏值） */
export function resolveCardPage(
  card: CardInstance,
  viewportWidth: number,
  paneLeftPx: number,
  pageWidthPx: number,
): number {
  const explicitPage = card.desktopLayout.page;
  if (typeof explicitPage === "number" && Number.isFinite(explicitPage)) {
    return Math.max(0, Math.floor(explicitPage));
  }
  const safeVpW = Number.isFinite(viewportWidth) && viewportWidth > 0 ? viewportWidth : 1;
  const safeXPct = Number.isFinite(card.desktopLayout.xPct) ? card.desktopLayout.xPct : 0;
  const safePaneLeft = Number.isFinite(paneLeftPx) ? paneLeftPx : 0;
  const left = safeXPct * safeVpW;
  if (left < safePaneLeft - 0.5) {
    return 0;
  }
  const width = Number.isFinite(pageWidthPx) && pageWidthPx > 0 ? pageWidthPx : 1;
  return Math.max(0, Math.floor((left - safePaneLeft + 0.5) / width));
}

export interface CrossPageSlotInput {
  /** 优先尝试摆放的页码（通常为当前页） */
  preferredPage: number;
  /** 单页可用内容宽度（推荐传完整视口宽并配合 minCol/reservedLeftPx，兼容旧局部宽度调用） */
  pageWidth: number;
  /** 单页可用内容高度 */
  pageHeight: number;
  /** 读取某页上已被占用的矩形（与 pageWidth 坐标系一致） */
  getOccupied: (page: number) => SmartRect[];
  /** 期望放置的卡片尺寸 */
  desired: { width: number; height: number };
  /** 主题开放的新建卡片落位策略（默认 flow-top-left） */
  placement?: ThemePlacementSpec;
  /** 最大允许页数上限，默认 MAX_DESKTOP_PAGES */
  maxPages?: number;
  /** 可选安全边距 */
  safeInsets?: SafeInsets;
  /** 可选：限制扫描列下界（配合完整视口宽度使用，避免分栏模式二次扣除左边距） */
  minCol?: number;
  /** 可选：限制扫描列上界（开区间） */
  maxColExclusive?: number;
  /** 可选：左侧保留像素宽度（未传 minCol 时自动换算为安全列下界） */
  reservedLeftPx?: number;
}

/**
 * 纯横向多页智能选位：统一使用节距栅格首次适配装箱器，绝不缩小卡片尺寸；
 * - 默认按 ltr（从左上向右）寻找空位；
 * - 主题声明 `perimeter-spine` 时按 rtl-spine（沿右侧脊线向下）寻找空位，保护中央视野；
 * - 放不下自动流转到后续页（最多 MAX_DESKTOP_PAGES）。
 */
export function findCrossPageSlot(
  input: CrossPageSlotInput,
): { page: number; slot: SmartRect } | null {
  if (
    !Number.isFinite(input.pageWidth) ||
    !Number.isFinite(input.pageHeight) ||
    input.pageWidth <= 0 ||
    input.pageHeight <= 0
  ) {
    return null;
  }
  const limit = Math.max(1, input.maxPages ?? MAX_DESKTOP_PAGES);
  const start = Math.min(limit - 1, Math.max(0, Math.floor(input.preferredPage)));
  const order: number[] = [];
  for (let p = start; p < limit; p += 1) {
    order.push(p);
  }
  for (let p = 0; p < start; p += 1) {
    order.push(p);
  }

  const scanOrder: "ltr" | "rtl" | "rtl-spine" =
    input.placement?.strategy === "perimeter-spine" ? "rtl-spine" : "ltr";

  for (const page of order) {
    const slot = findSmartSlot(
      { width: input.pageWidth, height: input.pageHeight },
      input.getOccupied(page),
      input.desired,
      input.safeInsets,
      {
        order: scanOrder,
        minCol: input.minCol,
        maxColExclusive: input.maxColExclusive,
        reservedLeftPx: input.reservedLeftPx,
      },
    );
    if (slot) {
      return { page, slot };
    }
  }
  return null;
}

/**
 * 删除任意空白页时，把其后所有页面的卡片页码前移 1 位（兼容未迁移的旧横向坐标）。
 * 若无卡片需要前移，返回 null（无需写盘）。
 */
export function shiftCardsAfterPageRemoval(
  cards: readonly CardInstance[],
  removedPage: number,
  viewportWidth: number,
  paneLeftPx: number,
  pageWidthPx: number,
  fixedCardIds: ReadonlySet<string>,
  viewportHeight?: number,
): CardInstance[] | null {
  const viewportKey =
    viewportHeight !== undefined && viewportHeight > 0
      ? `${Math.max(320, Math.round(viewportWidth))}x${Math.max(240, Math.round(viewportHeight))}`
      : null;
  let changed = false;
  const next = cards.map((card) => {
    if (fixedCardIds.has(card.id)) {
      return card;
    }
    const page = resolveCardPage(card, viewportWidth, paneLeftPx, pageWidthPx);
    if (page <= removedPage) {
      return card;
    }
    changed = true;
    const nextPage = page - 1;
    // 若该卡片仍为旧版全局拼接坐标，顺手归一为显式分页坐标
    const left = card.desktopLayout.xPct * viewportWidth;
    const inPageX =
      card.desktopLayout.page !== undefined
        ? Math.max(0, left - paneLeftPx)
        : Math.max(0, left - paneLeftPx - page * pageWidthPx);
    const nextXPct = Number(((paneLeftPx + inPageX) / Math.max(1, viewportWidth)).toFixed(6));
    const nextLayout = {
      ...card.desktopLayout,
      page: nextPage,
      xPct: nextXPct,
    };
    return {
      ...card,
      desktopLayout: nextLayout,
      ...(viewportKey
        ? {
            desktopLayoutsByViewport: {
              ...(card.desktopLayoutsByViewport ?? {}),
              [viewportKey]: { ...nextLayout },
            },
          }
        : {}),
    };
  });
  return changed ? next : null;
}

export interface ArrangeLayoutResult {
  cards: CardInstance[];
  pageCount: number;
  /** 仅在单张卡片本身超过单页最大容量被迫夹取时记录其 ID，正常情况下为空数组 */
  clampedIds: string[];
}

/**
 * 统一「整理布局」纯函数（严格尺寸不可变 + 节距栅格装箱 + 对称居中边距 + 多页安全流转）：
 * 1. 所有可见卡片严格保留其自身尺寸（仅在单张超过整页可用跨度时才做极端安全夹取）；
 * 2. 启用分栏时，左侧桌面整理卡归位到 (col=0, row=0)，右栏从 col=orgColSpan 开始，两栏间距恒为 GAP=16px；
 * 3. 右栏卡片按原页码分组，页内按原有视觉顺序用统一栅格矩阵 First-Fit 装箱，任意相邻卡片间距严格等于 16px；
 * 4. 整页内容区在视口内居中对齐，左右边距对称、上下边距对称，所有坐标均为整数像素；
 * 5. 单页放不下自动流转到后续页（最多 4 页），重排后自动收紧空页并刷新当前视口档案。
 */
export function arrangeCompactPagedLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
  options?: { disableSplitPane?: boolean; order?: "ltr" | "rtl" },
): ArrangeLayoutResult | null {
  if (!Number.isFinite(vp.width) || !Number.isFinite(vp.height) || vp.width <= 0 || vp.height <= 0) {
    return null;
  }

  const frame = computeGridFrame(vp, safeInsets);
  const viewportKey = `${frame.viewportWidth}x${frame.viewportHeight}`;
  const clampedIds: string[] = [];

  const organizer = cards.find(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const useFixedLeftPane =
    !options?.disableSplitPane && Boolean(organizer && frame.viewportWidth >= 960);

  let oldPaneLeft = 0;
  if (organizer) {
    oldPaneLeft =
      organizer.desktopLayout.xPct * frame.viewportWidth + organizer.desktopLayout.width;
    if (oldPaneLeft >= frame.viewportWidth - spanToPx(7)) {
      oldPaneLeft = 0;
    }
  }

  let organizerLayout: CardInstance["desktopLayout"] | null = null;
  let rightMinCol = 0;

  if (useFixedLeftPane && organizer) {
    // 保留原像素尺寸占位时采用向上取整，防止非对齐宽度与右栏间距跌破 GAP
    const rawColSpan =
      sanitizeSpan(organizer.desktopLayout.colSpan) ??
      pxToSpanCeil(organizer.desktopLayout.width || frame.contentWidth * 0.44, MIN_COMPACT_SPAN);
    const rawRowSpan =
      sanitizeSpan(organizer.desktopLayout.rowSpan) ??
      pxToSpanCeil(organizer.desktopLayout.height || frame.contentHeight, MIN_COMPACT_SPAN);

    // 预留右栏至少容纳右侧最宽单卡所需的最小列数（若右栏无卡则允许整理卡占满可用宽度）
    const rightCards = cards.filter((c) => !c.hidden && c.id !== organizer.id);
    const maxRightCardSpan =
      rightCards.length > 0
        ? Math.min(
            frame.cols - MIN_COMPACT_SPAN,
            Math.max(
              ...rightCards.map(
                (c) =>
                  sanitizeSpan(c.desktopLayout.colSpan) ??
                  pxToSpanCeil(c.desktopLayout.width || 304, MIN_COMPACT_SPAN),
              ),
            ),
          )
        : 0;
    const maxOrgCols = Math.max(MIN_COMPACT_SPAN, frame.cols - maxRightCardSpan);
    const orgColSpan = Math.min(rawColSpan, maxOrgCols);
    const orgRowSpan = Math.min(rawRowSpan, frame.rows);
    if (orgColSpan !== rawColSpan || orgRowSpan !== rawRowSpan) {
      clampedIds.push(organizer.id);
    }

    const baseRect = buildGridDesktopRect(organizer.desktopLayout, frame, {
      page: 0,
      col: 0,
      row: 0,
      colSpan: orgColSpan,
      rowSpan: orgRowSpan,
    });
    // 如果卡片未被极端夹取，严格保持其传入的原始 width/height（兼容未迁移的旧尺寸调用）
    organizerLayout =
      orgColSpan === rawColSpan && orgRowSpan === rawRowSpan
        ? {
            ...baseRect,
            width: organizer.desktopLayout.width || baseRect.width,
            height: organizer.desktopLayout.height || baseRect.height,
          }
        : baseRect;
    rightMinCol = orgColSpan;
  }

  const oldPageWidth = Math.max(320, frame.viewportWidth - oldPaneLeft);
  const flowCards = cards.filter(
    (c) => !c.hidden && !(useFixedLeftPane && c.id === organizer?.id),
  );
  const rightAvailCols = frame.cols - rightMinCol;
  // 仅在存在右栏卡片时校验右栏最小可用列数，避免纯整理卡占满宽度时误判失败
  if (flowCards.length > 0 && rightAvailCols < MIN_COMPACT_SPAN) {
    return null;
  }

  const groupedByPage = new Map<number, CardInstance[]>();
  for (const card of flowCards) {
    const p = Math.min(
      MAX_DESKTOP_PAGES - 1,
      resolveCardPage(card, frame.viewportWidth, oldPaneLeft, oldPageWidth),
    );
    const bucket = groupedByPage.get(p) ?? [];
    bucket.push(card);
    groupedByPage.set(p, bucket);
  }

  const occByPage: Uint8Array[] = Array.from(
    { length: MAX_DESKTOP_PAGES },
    () => new Uint8Array(frame.cols * frame.rows),
  );
  const assignedByPage: Array<
    Array<{
      card: CardInstance;
      col: number;
      row: number;
      colSpan: number;
      rowSpan: number;
      clamped: boolean;
    }>
  > = Array.from({ length: MAX_DESKTOP_PAGES }, () => []);

  const scanOrder = options?.order ?? "ltr";
  const sortedPageKeys = [...groupedByPage.keys()].sort((a, b) => a - b);

  for (const p of sortedPageKeys) {
    // 保持卡片原有视觉顺序（按离散 PITCH 行桶排序，保证严格弱序与完全确定性）
    const bucket = [...(groupedByPage.get(p) ?? [])].sort((a, b) => {
      const ay = a.desktopLayout.canvasY ?? a.desktopLayout.yPct * frame.viewportHeight;
      const by = b.desktopLayout.canvasY ?? b.desktopLayout.yPct * frame.viewportHeight;
      const bandA = Math.round((ay - frame.originY) / PITCH);
      const bandB = Math.round((by - frame.originY) / PITCH);
      if (bandA !== bandB) return bandA - bandB;
      return a.desktopLayout.xPct - b.desktopLayout.xPct || a.id.localeCompare(b.id);
    });

    const pageOrder: number[] = [];
    for (let cand = p; cand < MAX_DESKTOP_PAGES; cand += 1) {
      pageOrder.push(cand);
    }
    for (let cand = 0; cand < p; cand += 1) {
      pageOrder.push(cand);
    }

    for (const card of bucket) {
      const rawW = Math.round(card.desktopLayout.width || 304);
      const rawH = Math.round(card.desktopLayout.height || 240);
      const rawColSpan = sanitizeSpan(card.desktopLayout.colSpan) ?? pxToSpanCeil(rawW, 1);
      const rawRowSpan = sanitizeSpan(card.desktopLayout.rowSpan) ?? pxToSpanCeil(rawH, 1);

      // 绝不缩小卡片，仅在单卡本身宽/高超过整页可用跨度时做极端安全夹取
      const colSpan = Math.min(rawColSpan, rightAvailCols);
      const rowSpan = Math.min(rawRowSpan, frame.rows);
      const clamped = colSpan !== rawColSpan || rowSpan !== rawRowSpan;
      if (clamped) {
        clampedIds.push(card.id);
      }

      let placedPage = -1;
      let hit: { col: number; row: number } | null = null;
      for (const cand of pageOrder) {
        const slot = fitSpanInGrid(occByPage[cand], frame.cols, frame.rows, colSpan, rowSpan, {
          order: scanOrder,
          minCol: rightMinCol,
          maxColExclusive: frame.cols,
        });
        if (slot) {
          placedPage = cand;
          hit = slot;
          break;
        }
      }

      if (placedPage === -1 || !hit) {
        return null;
      }

      markSpanOccupied(occByPage[placedPage], frame.cols, hit.col, hit.row, colSpan, rowSpan);
      assignedByPage[placedPage].push({
        card,
        col: hit.col,
        row: hit.row,
        colSpan,
        rowSpan,
        clamped,
      });
    }
  }

  // 自动压缩中间空白页，生成连续页码 0 .. N-1
  const nonEmptyPages = assignedByPage.filter((list) => list.length > 0);
  const nextLayouts = new Map<string, CardInstance["desktopLayout"]>();
  if (useFixedLeftPane && organizer && organizerLayout) {
    nextLayouts.set(organizer.id, organizerLayout);
  }

  nonEmptyPages.forEach((items, compactPageIdx) => {
    for (const { card, col, row, colSpan, rowSpan, clamped } of items) {
      const rect = buildGridDesktopRect(card.desktopLayout, frame, {
        page: compactPageIdx,
        col,
        row,
        colSpan,
        rowSpan,
      });
      nextLayouts.set(
        card.id,
        clamped
          ? rect
          : {
              ...rect,
              width: card.desktopLayout.width || rect.width,
              height: card.desktopLayout.height || rect.height,
            },
      );
    }
  });

  const nextCards = cards.map((card) => {
    const layout = nextLayouts.get(card.id);
    if (!layout) return card;
    return {
      ...card,
      desktopLayout: layout,
      desktopLayoutsByViewport: {
        ...(card.desktopLayoutsByViewport ?? {}),
        [viewportKey]: { ...layout },
      },
    };
  });

  return {
    cards: nextCards,
    pageCount: Math.max(1, nonEmptyPages.length),
    clampedIds,
  };
}

/**
 * 经典主题（`classic-bento`）推荐尺寸与整理布局纯函数：
 * - 使用与分辨率无关的固定节距栅格跨度（n * PITCH - GAP），避免切换分辨率导致尺寸漂移；
 * - 自动暂时隐藏仅用于雪镜主题的 `desktop-clock` 时钟卡片；
 * - 随后交由统一节距装箱器排布，保证间距恒为 16px、边距对称。
 */
const STANDARD_SPINE_WIDTH_KEYS = new Set<string>([
  "notes",
  "clipboard-history",
  "container",
]);

/** 根据当前主题外观规格解析时钟卡片是否应当隐藏（未显式声明则保留原状） */
export function resolveThemeClockHidden(
  currentHidden: boolean,
  appearance?: ResolvedThemeAppearance | null,
  fallbackMode?: "classic" | "spine",
): boolean {
  const clockPresetHidden = appearance?.cardPresets?.["desktop-clock"]?.hidden;
  if (typeof clockPresetHidden === "boolean") {
    return clockPresetHidden;
  }
  if (
    appearance?.placement?.strategy === "perimeter-spine" ||
    appearance?.layoutPreset?.kind === "minimal-symmetric"
  ) {
    return false;
  }
  if (
    appearance?.layoutPreset?.kind === "classic-bento" ||
    appearance?.layoutPreset?.kind === "compact-bento" ||
    fallbackMode === "classic"
  ) {
    return true;
  }
  if (fallbackMode === "spine") {
    return false;
  }
  return currentHidden;
}

/** 读取主题包 cardPresets 中的 defaultSize 并换算为节距栅格跨度 */
function resolveThemePresetGridSpans(
  card: Pick<CardInstance, "kind" | "pluginTypeId" | "appearanceVariant">,
  appearance: ResolvedThemeAppearance | null | undefined,
  maxColSpan: number,
  maxRowSpan: number,
): { colSpan: number; rowSpan: number } | null {
  const key = card.pluginTypeId ?? card.kind;
  const preset = appearance?.cardPresets?.[key];
  if (!preset?.defaultSize) {
    return null;
  }
  const presetVariant = preset.variant ?? "standard";
  const effectiveVariant =
    card.appearanceVariant === "standard" || card.appearanceVariant === "compact"
      ? card.appearanceVariant
      : presetVariant;
  if (effectiveVariant !== presetVariant) {
    return null;
  }
  const { width, height } = preset.defaultSize;
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return null;
  }
  return {
    colSpan: Math.min(maxColSpan, Math.max(MIN_COMPACT_SPAN, pxToSpan(width, MIN_COMPACT_SPAN))),
    rowSpan: Math.min(maxRowSpan, Math.max(MIN_COMPACT_SPAN, pxToSpan(height, MIN_COMPACT_SPAN))),
  };
}

/** 将卡片更新为目标节距栅格跨度 */
function applyGridSpanToCard(card: CardInstance, colSpan: number, rowSpan: number): CardInstance {
  const nextW = spanToPx(colSpan);
  const nextH = spanToPx(rowSpan);
  if (
    nextW === card.desktopLayout.width &&
    nextH === card.desktopLayout.height &&
    colSpan === card.desktopLayout.colSpan &&
    rowSpan === card.desktopLayout.rowSpan
  ) {
    return card;
  }
  return {
    ...card,
    desktopLayout: {
      ...card.desktopLayout,
      colSpan,
      rowSpan,
      width: nextW,
      height: nextH,
    },
  };
}

export function arrangeClassicBentoLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
  appearance?: ResolvedThemeAppearance | null,
): ArrangeLayoutResult | null {
  if (!Number.isFinite(vp.width) || !Number.isFinite(vp.height) || vp.width <= 0 || vp.height <= 0) {
    return null;
  }
  const frame = computeGridFrame(vp, safeInsets);

  const splitMode = appearance?.workspace?.splitMode ?? "organizer-left";
  const disableSplitPane = splitMode === "none";
  const placementOrder: "ltr" | "rtl" =
    appearance?.placement?.strategy === "perimeter-spine" ? "rtl" : "ltr";

  const hasOrganizer = cards.some(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const useLeftPane = !disableSplitPane && hasOrganizer && frame.viewportWidth >= 960;
  // 经典 Bento 的整理卡恢复约 46% 视口宽（按 32px 节距栅格化），不再被 20 列硬上限压窄；
  // 右侧保留足够的列给标准卡片，宽屏维持 2~3 列装箱。
  const leftCols = useLeftPane
    ? Math.max(12, Math.min(frame.cols - 18, Math.round(frame.cols * 0.46)))
    : 14;
  const leftRows = frame.rows;
  const rightCols = Math.max(8, frame.cols - (useLeftPane ? leftCols : 0));
  // 右侧双列推荐固定跨度（最多 12 列 = 368px，最少 8 列 = 240px）
  const colSpanStd = Math.max(8, Math.min(12, Math.floor(rightCols / 2)));

  const normalized = cards.map((card) => {
    const key = card.pluginTypeId ?? card.kind;
    if (key === "desktop-clock") {
      const nextHidden = resolveThemeClockHidden(Boolean(card.hidden), appearance, "classic");
      if (nextHidden) {
        return card.hidden ? card : { ...card, hidden: true };
      }
      const unhidden = card.hidden ? { ...card, hidden: false } : card;
      const clockPreset = resolveThemePresetGridSpans(unhidden, appearance, rightCols, frame.rows);
      return applyGridSpanToCard(
        unhidden,
        clockPreset?.colSpan ?? 6,
        clockPreset?.rowSpan ?? 6,
      );
    }
    const explicitHidden = appearance?.cardPresets?.[key]?.hidden;
    if (typeof explicitHidden === "boolean" && explicitHidden !== Boolean(card.hidden)) {
      if (explicitHidden) {
        return { ...card, hidden: true };
      }
    }
    const workingCard =
      typeof explicitHidden === "boolean" && !explicitHidden && card.hidden
        ? { ...card, hidden: false }
        : card;
    // 只有当前主题确实声明了 compact 预设时才保留卡片级紧凑覆写，
    // 避免雪镜主题的 compact 残留把经典主题的邮箱继续压成胶囊。
    const compactAllowed = appearance?.cardPresets?.[key]?.variant === "compact";
    if (
      workingCard.hidden ||
      (workingCard.appearanceVariant === "compact" && compactAllowed)
    ) {
      return workingCard;
    }

    const presetSpans = resolveThemePresetGridSpans(
      workingCard,
      appearance,
      key === "desktop-organizer" ? leftCols : rightCols,
      frame.rows,
    );
    if (presetSpans) {
      return applyGridSpanToCard(workingCard, presetSpans.colSpan, presetSpans.rowSpan);
    }

    let nextColSpan =
      sanitizeSpan(workingCard.desktopLayout.colSpan) ??
      pxToSpan(workingCard.desktopLayout.width || 304, 8);
    let nextRowSpan =
      sanitizeSpan(workingCard.desktopLayout.rowSpan) ??
      pxToSpan(workingCard.desktopLayout.height || 240, 7);

    if (key === "desktop-organizer") {
      nextColSpan = leftCols;
      nextRowSpan = leftRows;
    } else if (key === "todo-list") {
      nextColSpan = colSpanStd;
      nextRowSpan = 10; // 304px
    } else if (key === "container") {
      nextColSpan = colSpanStd;
      nextRowSpan = 12; // 368px
    } else if (key === "notes") {
      nextColSpan = colSpanStd;
      nextRowSpan = 8; // 240px
    } else if (key === "clipboard-history") {
      nextColSpan = colSpanStd;
      nextRowSpan = 8; // 240px
    } else if (key === "quick-commands") {
      nextColSpan = Math.min(rightCols, Math.max(colSpanStd, 10)); // 304px+
      nextRowSpan = 9; // 272px
    } else if (key === "mail") {
      nextColSpan = Math.min(rightCols, Math.max(colSpanStd, 11)); // 336px+
      nextRowSpan = 11; // 336px
    } else {
      nextColSpan = Math.min(rightCols, Math.max(colSpanStd, nextColSpan));
      nextRowSpan = Math.min(frame.rows, Math.max(8, nextRowSpan));
    }

    return applyGridSpanToCard(workingCard, nextColSpan, nextRowSpan);
  });

  return arrangeCompactPagedLayout(normalized, vp, frame.insets, {
    disableSplitPane,
    order: placementOrder,
  });
}

/**
 * 极简贴纸环绕布局（支持主题扩展 `placement.spineWidth` 与 `cardPresets.*.defaultSize`）：
 * - 默认右侧脊线 12 列（368px）= 圆形时钟 6×6（176×176）+ 16px + 密码箱 6×6（176×176）；
 *   若扩展主题声明了不同的 `spineWidth` 或 `cardPresets[key].defaultSize`，按节距栅格自适应推导。
 */
export function arrangeMinimalSymmetricLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
  appearance?: ResolvedThemeAppearance | null,
): ArrangeLayoutResult | null {
  if (!Number.isFinite(vp.width) || !Number.isFinite(vp.height) || vp.width <= 0 || vp.height <= 0) {
    return null;
  }
  const insets = resolveSafeInsets({
    top: safeInsets?.top ?? 116,
    bottom: safeInsets?.bottom ?? 76,
    left: safeInsets?.left ?? MARGIN_MIN,
    right: safeInsets?.right ?? MARGIN_MIN,
  });
  const frame = computeGridFrame(vp, insets);
  const viewportKey = `${frame.viewportWidth}x${frame.viewportHeight}`;

  const spineWidthPx = appearance?.placement?.spineWidth;
  const RIGHT_SPINE_SPAN = Math.max(
    8,
    Math.min(
      Math.max(8, frame.cols - 2),
      spineWidthPx && Number.isFinite(spineWidthPx) && spineWidthPx > 0
        ? pxToSpan(spineWidthPx, 12)
        : 12,
    ),
  ); // 默认 12*32 - 16 = 368px
  const SQUARE_SPAN = Math.max(4, Math.floor(RIGHT_SPINE_SPAN / 2)); // 默认 6*32 - 16 = 176px
  const PILL_ROW_SPAN = 2;     // 2*32 - 16 = 48px
  const TODO_ROW_SPAN = 7;     // 7*32 - 16 = 208px
  const maxOrgCols = Math.max(10, frame.cols - RIGHT_SPINE_SPAN - 2);
  const ORG_TARGET_COLS = Math.min(14, maxOrgCols);
  const ORG_TARGET_ROWS = Math.min(13, frame.rows); // 400px

  const normalized = cards.map((card) => {
    const key = card.pluginTypeId ?? card.kind;
    let workingCard = card;
    if (key === "desktop-clock") {
      const nextHidden = resolveThemeClockHidden(Boolean(card.hidden), appearance, "spine");
      if (nextHidden) {
        return card.hidden ? card : { ...card, hidden: true };
      }
      if (card.hidden) {
        workingCard = { ...card, hidden: false };
      }
    } else {
      const explicitHidden = appearance?.cardPresets?.[key]?.hidden;
      if (explicitHidden === true) {
        return card.hidden ? card : { ...card, hidden: true };
      }
      if (explicitHidden === false && card.hidden) {
        workingCard = { ...card, hidden: false };
      }
    }
    if (workingCard.hidden || workingCard.appearanceVariant === "standard") {
      return workingCard;
    }

    const presetSpans = resolveThemePresetGridSpans(
      workingCard,
      appearance,
      key === "desktop-organizer" ? maxOrgCols : RIGHT_SPINE_SPAN,
      frame.rows,
    );
    if (presetSpans) {
      return applyGridSpanToCard(workingCard, presetSpans.colSpan, presetSpans.rowSpan);
    }

    let colSpan =
      sanitizeSpan(workingCard.desktopLayout.colSpan) ??
      pxToSpan(workingCard.desktopLayout.width || spanToPx(RIGHT_SPINE_SPAN), MIN_COMPACT_SPAN);
    let rowSpan =
      sanitizeSpan(workingCard.desktopLayout.rowSpan) ??
      pxToSpan(workingCard.desktopLayout.height || spanToPx(TODO_ROW_SPAN), MIN_COMPACT_SPAN);

    if (key === "desktop-clock") {
      colSpan = SQUARE_SPAN;
      rowSpan = SQUARE_SPAN;
    } else if (key === "vault") {
      colSpan = SQUARE_SPAN;
      rowSpan = SQUARE_SPAN;
    } else if (key === "mail") {
      colSpan = RIGHT_SPINE_SPAN;
      rowSpan = PILL_ROW_SPAN;
    } else if (key === "quick-commands") {
      colSpan = RIGHT_SPINE_SPAN;
      rowSpan = PILL_ROW_SPAN;
    } else if (key === "todo-list") {
      colSpan = RIGHT_SPINE_SPAN;
      rowSpan = TODO_ROW_SPAN;
    } else if (key === "desktop-organizer") {
      colSpan = ORG_TARGET_COLS;
      rowSpan = ORG_TARGET_ROWS;
    } else if (STANDARD_SPINE_WIDTH_KEYS.has(key)) {
      colSpan = RIGHT_SPINE_SPAN;
      rowSpan = Math.min(TODO_ROW_SPAN, Math.max(6, rowSpan));
    } else {
      // 第三方插件卡未提供 cardPresets.defaultSize 时，尽量保留其自声明跨度，仅钳位到脊线宽度内
      colSpan = Math.min(RIGHT_SPINE_SPAN, Math.max(MIN_COMPACT_SPAN, colSpan));
      rowSpan = Math.min(TODO_ROW_SPAN, Math.max(MIN_COMPACT_SPAN, rowSpan));
    }

    return applyGridSpanToCard(workingCard, colSpan, rowSpan);
  });

  const disableSplitPane = (appearance?.workspace?.splitMode ?? "none") === "none";
  const packOrder: "ltr" | "rtl" =
    appearance?.placement?.strategy === "flow-top-left" ? "ltr" : "rtl";

  const compact = arrangeCompactPagedLayout(normalized, vp, insets, {
    disableSplitPane,
    order: packOrder,
  });
  if (!compact) return null;

  const organizerCards = compact.cards.filter(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const organizerIds = new Set(organizerCards.map((c) => c.id));
  const adjusted = [...compact.cards];
  const rightAreaCards = adjusted.filter((c) => !c.hidden && !organizerIds.has(c.id));

  const page0Cards = rightAreaCards.filter((c) => (c.desktopLayout.page ?? 0) === 0);

  // 为所有页构建真实占用矩阵与左栏列占位，防止任何跨页溢出或整理卡左移造成重叠
  const occByPage: Uint8Array[] = Array.from(
    { length: MAX_DESKTOP_PAGES },
    () => new Uint8Array(frame.cols * frame.rows),
  );
  const leftColsByPage = new Array<number>(MAX_DESKTOP_PAGES).fill(0);

  const readCardGrid = (card: CardInstance) => {
    const dl = card.desktopLayout;
    const page = Math.min(
      MAX_DESKTOP_PAGES - 1,
      Math.max(0, typeof dl.page === "number" && Number.isFinite(dl.page) ? Math.floor(dl.page) : 0),
    );
    const colSpan = Math.min(
      frame.cols,
      sanitizeSpan(dl.colSpan) ?? pxToSpanCeil(dl.width, MIN_COMPACT_SPAN),
    );
    const rowSpan = Math.min(
      frame.rows,
      sanitizeSpan(dl.rowSpan) ?? pxToSpanCeil(dl.height, MIN_COMPACT_SPAN),
    );
    const col =
      typeof dl.col === "number" && Number.isInteger(dl.col)
        ? Math.max(0, Math.min(frame.cols - colSpan, dl.col))
        : Math.max(
            0,
            Math.min(
              frame.cols - colSpan,
              Math.round((dl.xPct * frame.viewportWidth - frame.originX) / PITCH),
            ),
          );
    const row =
      typeof dl.row === "number" && Number.isInteger(dl.row)
        ? Math.max(0, Math.min(frame.rows - rowSpan, dl.row))
        : Math.max(
            0,
            Math.min(
              frame.rows - rowSpan,
              Math.round(((dl.canvasY ?? dl.yPct * frame.viewportHeight) - frame.originY) / PITCH),
            ),
          );
    return { page, col, row, colSpan, rowSpan };
  };

  const buildPreservingStandardRect = (
    card: CardInstance,
    grid: { page: number; col: number; row: number; colSpan: number; rowSpan: number },
    clamped: boolean,
  ): CardInstance["desktopLayout"] => {
    const rect = buildGridDesktopRect(card.desktopLayout, frame, grid);
    if (card.appearanceVariant === "standard" && !clamped) {
      return {
        ...rect,
        width: card.desktopLayout.width || rect.width,
        height: card.desktopLayout.height || rect.height,
      };
    }
    return rect;
  };

  const updates = new Map<string, CardInstance["desktopLayout"]>();
  const movedOrganizersLeft = organizerCards.length > 0 && frame.viewportWidth >= 960;
  if (movedOrganizersLeft) {
    let leftRow = 0;
    let leftPage = 0;
    for (const orgCard of organizerCards) {
      const rawCs =
        sanitizeSpan(orgCard.desktopLayout.colSpan) ??
        pxToSpanCeil(orgCard.desktopLayout.width, MIN_COMPACT_SPAN);
      const cs = Math.min(frame.cols, rawCs);
      const rawRs =
        sanitizeSpan(orgCard.desktopLayout.rowSpan) ??
        pxToSpanCeil(orgCard.desktopLayout.height, MIN_COMPACT_SPAN);
      const rs = Math.min(frame.rows, rawRs);

      if (leftRow + rs > frame.rows) {
        if (leftPage + 1 >= MAX_DESKTOP_PAGES) {
          // 整理卡总高超出最大页数上限，安全回退而非越界累加行号
          return null;
        }
        leftPage += 1;
        leftRow = 0;
      }
      if (leftRow + rs > frame.rows) {
        return null;
      }

      updates.set(
        orgCard.id,
        buildPreservingStandardRect(
          orgCard,
          { page: leftPage, col: 0, row: leftRow, colSpan: cs, rowSpan: rs },
          cs !== rawCs || rs !== rawRs,
        ),
      );
      markSpanOccupied(occByPage[leftPage], frame.cols, 0, leftRow, cs, rs, frame.rows);
      leftColsByPage[leftPage] = Math.max(leftColsByPage[leftPage], cs);
      leftRow += rs;
    }
  } else {
    for (const orgCard of organizerCards) {
      const box = readCardGrid(orgCard);
      markSpanOccupied(
        occByPage[box.page],
        frame.cols,
        box.col,
        box.row,
        box.colSpan,
        box.rowSpan,
        frame.rows,
      );
    }
  }

  const page0LeftCols = leftColsByPage[0];
  const rightAvailCols = frame.cols - page0LeftCols;

  interface OverflowEntry {
    card: CardInstance;
    cs: number;
    rs: number;
    clamped: boolean;
    startPage: number;
  }

  const placeOverflowQueue = (queue: OverflowEntry[]): boolean => {
    for (const item of queue) {
      let placed = false;
      for (let p = item.startPage; p < MAX_DESKTOP_PAGES; p += 1) {
        const minCol = leftColsByPage[p];
        const hit = fitSpanInGrid(occByPage[p], frame.cols, frame.rows, item.cs, item.rs, {
          order: "rtl-spine",
          minCol,
          maxColExclusive: frame.cols,
        });
        if (hit) {
          markSpanOccupied(occByPage[p], frame.cols, hit.col, hit.row, item.cs, item.rs, frame.rows);
          updates.set(
            item.card.id,
            buildPreservingStandardRect(
              item.card,
              { page: p, col: hit.col, row: hit.row, colSpan: item.cs, rowSpan: item.rs },
              item.clamped,
            ),
          );
          placed = true;
          break;
        }
      }
      if (!placed) {
        return false;
      }
    }
    return true;
  };

  if (page0Cards.length > 0 && rightAvailCols >= RIGHT_SPINE_SPAN) {
    const overflowQueue: OverflowEntry[] = [];

    // 先将留在 page 1..N 的右栏已有卡片写入真实占用矩阵；若与跨页整理卡冲突则并入重排队列
    for (const card of rightAreaCards) {
      const box = readCardGrid(card);
      if (box.page === 0) continue;
      if (
        box.col >= leftColsByPage[box.page] &&
        isSpanFree(occByPage[box.page], frame.cols, box.col, box.row, box.colSpan, box.rowSpan, frame.rows)
      ) {
        markSpanOccupied(
          occByPage[box.page],
          frame.cols,
          box.col,
          box.row,
          box.colSpan,
          box.rowSpan,
          frame.rows,
        );
      } else {
        overflowQueue.push({
          card,
          cs: box.colSpan,
          rs: box.rowSpan,
          clamped: false,
          startPage: box.page,
        });
      }
    }

    const spineCol = frame.cols - RIGHT_SPINE_SPAN;
    const clockCard = page0Cards.find((c) => (c.pluginTypeId ?? c.kind) === "desktop-clock");
    const vaultCard = page0Cards.find(
      (c) => (c.pluginTypeId ?? c.kind) === "vault" && c.appearanceVariant !== "standard",
    );
    const clockBox = clockCard ? readCardGrid(clockCard) : null;
    const vaultBox = vaultCard ? readCardGrid(vaultCard) : null;
    const pairSideBySide = Boolean(
      clockCard &&
        vaultCard &&
        clockBox &&
        vaultBox &&
        clockBox.colSpan + vaultBox.colSpan <= RIGHT_SPINE_SPAN &&
        clockBox.rowSpan === vaultBox.rowSpan &&
        clockBox.rowSpan <= frame.rows,
    );

    let cursorRow = 0;

    if (pairSideBySide && clockCard && vaultCard && clockBox && vaultBox) {
      updates.set(
        clockCard.id,
        buildGridDesktopRect(clockCard.desktopLayout, frame, {
          page: 0,
          col: spineCol,
          row: cursorRow,
          colSpan: clockBox.colSpan,
          rowSpan: clockBox.rowSpan,
        }),
      );
      markSpanOccupied(occByPage[0], frame.cols, spineCol, cursorRow, clockBox.colSpan, clockBox.rowSpan, frame.rows);
      updates.set(
        vaultCard.id,
        buildGridDesktopRect(vaultCard.desktopLayout, frame, {
          page: 0,
          col: spineCol + clockBox.colSpan,
          row: cursorRow,
          colSpan: vaultBox.colSpan,
          rowSpan: vaultBox.rowSpan,
        }),
      );
      markSpanOccupied(
        occByPage[0],
        frame.cols,
        spineCol + clockBox.colSpan,
        cursorRow,
        vaultBox.colSpan,
        vaultBox.rowSpan,
        frame.rows,
      );
      cursorRow += clockBox.rowSpan;
    }

    const remainingPage0 = page0Cards
      .filter((c) => !(pairSideBySide && (c.id === clockCard?.id || c.id === vaultCard?.id)))
      .sort((a, b) => {
        const order = (c: CardInstance) => {
          const k = c.pluginTypeId ?? c.kind;
          if (k === "desktop-clock") return 0;
          if (k === "vault") return 1;
          if (k === "mail") return 2;
          if (k === "quick-commands") return 3;
          if (k === "todo-list") return 4;
          return 5;
        };
        return order(a) - order(b);
      });

    for (const card of remainingPage0) {
      // 直接沿用 normalized 阶段按主题契约/自声明算出的跨度，避免重复硬编码覆盖第三方预设
      const rawCs =
        sanitizeSpan(card.desktopLayout.colSpan) ??
        pxToSpanCeil(card.desktopLayout.width, MIN_COMPACT_SPAN);
      const cs = Math.min(rightAvailCols, rawCs);
      const rawRs =
        sanitizeSpan(card.desktopLayout.rowSpan) ??
        pxToSpanCeil(card.desktopLayout.height, MIN_COMPACT_SPAN);
      const rs = Math.min(frame.rows, rawRs);
      const clamped = cs !== rawCs || rs !== rawRs;
      const col = frame.cols - cs;

      if (
        col >= page0LeftCols &&
        cursorRow + rs <= frame.rows &&
        isSpanFree(occByPage[0], frame.cols, col, cursorRow, cs, rs, frame.rows)
      ) {
        markSpanOccupied(occByPage[0], frame.cols, col, cursorRow, cs, rs, frame.rows);
        updates.set(
          card.id,
          buildPreservingStandardRect(
            card,
            { page: 0, col, row: cursorRow, colSpan: cs, rowSpan: rs },
            clamped,
          ),
        );
        cursorRow += rs;
      } else {
        overflowQueue.push({ card, cs, rs, clamped, startPage: 1 });
      }
    }

    if (!placeOverflowQueue(overflowQueue)) {
      return null;
    }
  } else if (movedOrganizersLeft && rightAreaCards.length > 0) {
    // 整理卡左移生效但未走右侧脊线重排（如窄屏）：确保所有右栏卡片与左移整理卡无重叠
    const conflicted: OverflowEntry[] = [];
    for (const card of rightAreaCards) {
      const box = readCardGrid(card);
      if (
        box.col >= leftColsByPage[box.page] &&
        isSpanFree(occByPage[box.page], frame.cols, box.col, box.row, box.colSpan, box.rowSpan, frame.rows)
      ) {
        markSpanOccupied(
          occByPage[box.page],
          frame.cols,
          box.col,
          box.row,
          box.colSpan,
          box.rowSpan,
          frame.rows,
        );
      } else {
        conflicted.push({
          card,
          cs: box.colSpan,
          rs: box.rowSpan,
          clamped: false,
          startPage: box.page,
        });
      }
    }
    if (!placeOverflowQueue(conflicted)) {
      return null;
    }
  }

  // 只要存在任何位置更新（包括纯整理卡左移），都完整应用回最终结果
  if (updates.size === 0) {
    return compact;
  }

  const finalCards = adjusted.map((card) => {
    const next = updates.get(card.id);
    if (!next) return card;
    return {
      ...card,
      desktopLayout: next,
      desktopLayoutsByViewport: {
        ...(card.desktopLayoutsByViewport ?? {}),
        [viewportKey]: { ...next },
      },
    };
  });

  const maxPage = finalCards
    .filter((c) => !c.hidden)
    .reduce((m, c) => Math.max(m, c.desktopLayout.page ?? 0), 0);
  return {
    cards: finalCards,
    pageCount: Math.max(1, maxPage + 1),
    clampedIds: compact.clampedIds,
  };
}

/** 根据主题完整外观规格选择推荐推荐重排引擎（对扩展主题开放 `placement.strategy` 与 `layoutPreset`） */
export function arrangeThemeRecommendedLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
  appearance?: ResolvedThemeAppearance | null,
): ArrangeLayoutResult | null {
  const useSpine =
    appearance?.layoutPreset?.kind === "minimal-symmetric" ||
    appearance?.placement?.strategy === "perimeter-spine";
  return useSpine
    ? arrangeMinimalSymmetricLayout(cards, vp, safeInsets, appearance)
    : arrangeClassicBentoLayout(cards, vp, safeInsets, appearance);
}
