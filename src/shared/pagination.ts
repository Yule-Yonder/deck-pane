// 视口翻页几何：页数 / 整页平移偏移 / 骑缝吸附 / 抽屉分页切片 / 多页自动落位与删空页重排
import { resolveSafeInsets, type SafeInsets } from "./layoutEngine";
import { findSmartSlot, type SmartRect } from "./smartSlot";
import type { ThemePlacementSpec } from "./ipc";
import type { CardInstance } from "./types";

/** 桌面最大页数上限 */
export const MAX_DESKTOP_PAGES = 4;

/** 底部边距安全区高度（取消底部分页栏后与左侧整理卡底边距保持一致，释放全部底部空间） */
export const PAGE_BAR_RESERVE_PX = 20;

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

/** 统一解析卡片归属页码（优先显式 page，旧数据按横向页宽换算） */
export function resolveCardPage(
  card: CardInstance,
  viewportWidth: number,
  paneLeftPx: number,
  pageWidthPx: number,
): number {
  if (card.desktopLayout.page !== undefined) {
    return Math.max(0, Math.floor(card.desktopLayout.page));
  }
  const left = card.desktopLayout.xPct * viewportWidth;
  if (left < paneLeftPx - 0.5) {
    return 0;
  }
  const width = Math.max(1, pageWidthPx);
  return Math.max(0, Math.floor((left - paneLeftPx + 0.5) / width));
}

export interface CrossPageSlotInput {
  /** 优先尝试摆放的页码（通常为当前页） */
  preferredPage: number;
  /** 单页可用内容宽度（不含左栏固定区） */
  pageWidth: number;
  /** 单页可用内容高度（已扣除底部分页栏安全区） */
  pageHeight: number;
  /** 读取某页上已被占用的页内局部矩形 */
  getOccupied: (page: number) => SmartRect[];
  /** 期望放置的卡片尺寸 */
  desired: { width: number; height: number };
  /** 主题开放的新建卡片落位策略（默认 flow-top-left） */
  placement?: ThemePlacementSpec;
  /** 最大允许页数上限，默认 MAX_DESKTOP_PAGES */
  maxPages?: number;
}

/**
 * 贴边视觉脊线落位（perimeter-spine）：先沿右侧脊线垂直向下查找空位，其次左侧边带，最后才考虑其它空区，保护中央壁纸视野。
 */
function findPerimeterEdgeSlot(
  pageWidth: number,
  pageHeight: number,
  occupied: SmartRect[],
  desired: { width: number; height: number },
  spineWidth = 396,
): SmartRect | null {
  const marginX = 28;
  const marginY = 24;
  const gap = 14;
  const step = 16;
  const w = Math.min(desired.width, Math.max(120, pageWidth - marginX * 2));
  const h = Math.min(desired.height, Math.max(48, pageHeight - marginY * 2));
  const maxY = pageHeight - marginY - h;
  if (maxY < marginY) {
    return null;
  }

  const hitsOccupied = (cand: SmartRect) =>
    occupied.some(
      (r) =>
        cand.x < r.x + r.width + gap &&
        cand.x + cand.width + gap > r.x &&
        cand.y < r.y + r.height + gap &&
        cand.y + cand.height + gap > r.y,
    );

  // 1) 右侧脊线列（对齐右边距，或对齐脊线起点）
  const rightSpineLeft = Math.max(marginX, pageWidth - marginX - Math.max(w, Math.min(spineWidth, w)));
  const candidateXs = [rightSpineLeft, marginX].filter(
    (x, idx, arr) => x >= marginX && x + w <= pageWidth - marginX && arr.indexOf(x) === idx,
  );

  for (const x of candidateXs) {
    for (let y = marginY; y <= maxY; y += step) {
      const cand: SmartRect = { x, y, width: w, height: h };
      if (!hitsOccupied(cand)) {
        return cand;
      }
    }
  }
  return null;
}

/**
 * 纯横向多页智能选位：默认按当前页左上向下寻找空位，支持主题包声明 `perimeter-spine` 贴边脊线落位；
 * 放不下自动流转到后续页（最多 MAX_DESKTOP_PAGES），保护中央视野与已有卡片。
 */
export function findCrossPageSlot(
  input: CrossPageSlotInput,
): { page: number; slot: SmartRect } | null {
  const limit = Math.max(1, input.maxPages ?? MAX_DESKTOP_PAGES);
  const start = Math.min(limit - 1, Math.max(0, Math.floor(input.preferredPage)));
  const order: number[] = [];
  for (let p = start; p < limit; p += 1) {
    order.push(p);
  }
  for (let p = 0; p < start; p += 1) {
    order.push(p);
  }

  const usableHeight = Math.max(200, input.pageHeight);
  if (input.placement?.strategy === "perimeter-spine") {
    for (const page of order) {
      const slot = findPerimeterEdgeSlot(
        input.pageWidth,
        usableHeight,
        input.getOccupied(page),
        input.desired,
        input.placement.spineWidth,
      );
      if (slot) {
        return { page, slot };
      }
    }
  }

  for (const page of order) {
    const slot = findSmartSlot(
      { width: input.pageWidth, height: usableHeight },
      input.getOccupied(page),
      input.desired,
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
    const nextXPct = Number(((paneLeftPx + inPageX) / Math.max(1, viewportWidth)).toFixed(4));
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

const COMPACT_MARGIN = 20;
const COMPACT_GAP = 14;
const COMPACT_MIN_CARD_W = 224;
const COMPACT_MIN_CARD_H = 176;
const COMPACT_MIN_ORGANIZER_W = 280;
const COMPACT_MIN_ORGANIZER_H = 220;

interface CompactRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 检测新矩形与已放置矩形是否保持至少 gap 的安全间距 */
function overlapsWithGap(a: CompactRect, b: CompactRect, gap: number): boolean {
  return (
    a.x < b.x + b.width + gap &&
    a.x + a.width + gap > b.x &&
    a.y < b.y + b.height + gap &&
    a.y + a.height + gap > b.y
  );
}

/**
 * 二维紧凑装箱（保留卡片原始宽高，优先填补左上空洞并奖励对齐基线）：
 * 候选点仅来自已放置卡片的左/右/顶/底延伸线，O(k^3) 极速求解（十余张卡耗时 < 0.1ms）
 */
function placeCompactRect(
  placed: readonly CompactRect[],
  width: number,
  height: number,
  areaWidth: number,
  areaHeight: number,
  gap: number,
): CompactRect | null {
  if (width > areaWidth || height > areaHeight) {
    return null;
  }

  const xSet = new Set<number>([0]);
  const ySet = new Set<number>([0]);
  const alignedXs = new Set<number>([0]);
  const alignedYs = new Set<number>([0]);

  for (const r of placed) {
    alignedXs.add(r.x);
    alignedYs.add(r.y);
    xSet.add(r.x);
    ySet.add(r.y);
    const nextX = r.x + r.width + gap;
    if (nextX + width <= areaWidth) {
      xSet.add(nextX);
    }
    const nextY = r.y + r.height + gap;
    if (nextY + height <= areaHeight) {
      ySet.add(nextY);
    }
  }

  const xs = [...xSet].filter((x) => x >= 0 && x + width <= areaWidth).sort((a, b) => a - b);
  const ys = [...ySet].filter((y) => y >= 0 && y + height <= areaHeight).sort((a, b) => a - b);

  let best: CompactRect | null = null;
  let bestScore = Number.POSITIVE_INFINITY;

  for (const y of ys) {
    // 剪枝：若当前 y 本身已明显劣于已有最优解，无需继续向下搜索
    if (best && y * 1000 - 12 > bestScore) {
      break;
    }
    for (const x of xs) {
      const candidate: CompactRect = { x, y, width, height };
      if (placed.some((other) => overlapsWithGap(candidate, other, gap))) {
        continue;
      }
      // 紧凑评分：主权重靠上(y)、次权重靠左(x)；贴齐已有列线/行线给予轻微奖励，形成自然网格韵律
      const alignBonus = (alignedXs.has(x) ? -6 : 0) + (alignedYs.has(y) ? -4 : 0);
      const score = y * 1000 + x + alignBonus;
      if (score < bestScore) {
        bestScore = score;
        best = candidate;
      }
    }
  }

  return best;
}

/**
 * 统一「重排紧凑布局」纯函数（保留用户自定义卡片尺寸 + 二维紧凑填洞 + 多页安全流转）：
 * 1. 左侧桌面整理卡归位到左上角并严格保留用户自定义宽高（仅在超出安全屏宽/屏高时做边界夹取）；
 * 2. 右栏按卡片既有页码分组，保留每张卡片自定义宽高，在页内按原有视觉顺序做二维紧密贴合排布
 *    （统一 14px 间距、自动填补矮卡下方空洞、优先对齐列线/行线、底部避开分页栏）；
 * 3. 单页超出屏幕容量时自动流转到有空位的页面（最多 MAX_DESKTOP_PAGES 页），重排后自动收紧空页；
 * 4. 同步刷新当前视口档案 desktopLayoutsByViewport，防止下次窗口缩放把重排结果覆盖回去。
 */
export function arrangeCompactPagedLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
  options?: { disableSplitPane?: boolean },
): { cards: CardInstance[]; pageCount: number } | null {
  const vpW = Math.max(320, Math.round(vp.width));
  const vpH = Math.max(240, Math.round(vp.height));
  if (!Number.isFinite(vpW) || !Number.isFinite(vpH)) {
    return null;
  }

  const topInset = safeInsets?.top !== undefined ? Math.max(COMPACT_MARGIN, Math.round(safeInsets.top)) : COMPACT_MARGIN;
  const bottomInset = safeInsets?.bottom !== undefined ? Math.max(PAGE_BAR_RESERVE_PX, Math.round(safeInsets.bottom)) : PAGE_BAR_RESERVE_PX;
  const leftInset = safeInsets?.left !== undefined ? Math.max(COMPACT_MARGIN, Math.round(safeInsets.left)) : COMPACT_MARGIN;
  const rightInset = safeInsets?.right !== undefined ? Math.max(COMPACT_MARGIN, Math.round(safeInsets.right)) : COMPACT_MARGIN;

  const viewportKey = `${vpW}x${vpH}`;
  const organizer = cards.find(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const useFixedLeftPane = !options?.disableSplitPane && Boolean(organizer && vpW >= 960);

  let organizerLayout: CardInstance["desktopLayout"] | null = null;
  let rightLeft = leftInset;
  let oldPaneLeft = 0;

  if (organizer) {
    oldPaneLeft =
      organizer.desktopLayout.xPct * vpW + organizer.desktopLayout.width;
    if (oldPaneLeft >= vpW - COMPACT_MIN_CARD_W) {
      oldPaneLeft = 0;
    }
  }

  if (useFixedLeftPane && organizer) {
    // 保留用户自定义的整理卡宽高，仅在超过安全区（需为右栏留出至少一张最小卡宽）时夹取
    const maxLeftW = Math.max(
      COMPACT_MIN_ORGANIZER_W,
      vpW - leftInset - rightInset - COMPACT_GAP - COMPACT_MIN_CARD_W,
    );
    const leftW = Math.max(
      COMPACT_MIN_ORGANIZER_W,
      Math.min(maxLeftW, Math.round(organizer.desktopLayout.width || vpW * 0.44)),
    );
    const maxLeftH = Math.max(COMPACT_MIN_ORGANIZER_H, vpH - topInset - bottomInset);
    const leftH = Math.max(
      COMPACT_MIN_ORGANIZER_H,
      Math.min(maxLeftH, Math.round(organizer.desktopLayout.height || maxLeftH)),
    );
    organizerLayout = {
      ...organizer.desktopLayout,
      page: 0,
      xPct: Number((leftInset / vpW).toFixed(4)),
      yPct: Number((topInset / vpH).toFixed(4)),
      canvasY: topInset,
      width: leftW,
      height: leftH,
    };
    rightLeft = leftInset + leftW + COMPACT_GAP;
  }

  const rightWidth = vpW - rightLeft - rightInset;
  const usableHeight = Math.max(
    COMPACT_MIN_CARD_H,
    vpH - topInset - bottomInset,
  );
  if (rightWidth < COMPACT_MIN_CARD_W) {
    return null;
  }

  const oldPageWidth = Math.max(320, vpW - oldPaneLeft);

  // 收集参与右栏紧凑排布的可见卡片，按原页码分组
  const flowCards = cards.filter(
    (c) => !c.hidden && !(useFixedLeftPane && c.id === organizer?.id),
  );

  const groupedByPage = new Map<number, CardInstance[]>();
  for (const card of flowCards) {
    const p = Math.min(
      MAX_DESKTOP_PAGES - 1,
      resolveCardPage(card, vpW, oldPaneLeft, oldPageWidth),
    );
    const bucket = groupedByPage.get(p) ?? [];
    bucket.push(card);
    groupedByPage.set(p, bucket);
  }

  // 每页维护已放置矩形列表与对应卡片结果
  const placedByPage: CompactRect[][] = Array.from(
    { length: MAX_DESKTOP_PAGES },
    () => [],
  );
  const assignedByPage: Array<Array<{ card: CardInstance; rect: CompactRect }>> =
    Array.from({ length: MAX_DESKTOP_PAGES }, () => []);

  const sortedPageKeys = [...groupedByPage.keys()].sort((a, b) => a - b);
  for (const p of sortedPageKeys) {
    // 保持卡片原有视觉顺序（从上到下、从左到右，40px 容差视为同一行）
    const bucket = [...(groupedByPage.get(p) ?? [])].sort((a, b) => {
      const ay = a.desktopLayout.canvasY ?? a.desktopLayout.yPct * vpH;
      const by = b.desktopLayout.canvasY ?? b.desktopLayout.yPct * vpH;
      if (Math.abs(ay - by) > 40) return ay - by;
      return a.desktopLayout.xPct - b.desktopLayout.xPct;
    });

    // 构建当前页优先、后续页顺延、前序页回溯的搜索顺序
    const pageOrder: number[] = [];
    for (let cand = p; cand < MAX_DESKTOP_PAGES; cand += 1) {
      pageOrder.push(cand);
    }
    for (let cand = 0; cand < p; cand += 1) {
      pageOrder.push(cand);
    }

    for (const card of bucket) {
      // 保留用户自定义宽高；对圆形/胶囊贴纸类超紧凑尺寸（148×148 / 52px 高）免除 224×176 强制拉伸
      const rawW = Math.round(card.desktopLayout.width || 320);
      const rawH = Math.round(card.desktopLayout.height || 240);
      const minW = rawW >= 120 && rawW < COMPACT_MIN_CARD_W ? rawW : COMPACT_MIN_CARD_W;
      const minH = rawH >= 44 && rawH < COMPACT_MIN_CARD_H ? rawH : COMPACT_MIN_CARD_H;
      const cardW = Math.max(minW, Math.min(rightWidth, rawW));
      const cardH = Math.max(minH, Math.min(usableHeight, rawH));

      let placedPage = -1;
      let placedRect: CompactRect | null = null;
      for (const cand of pageOrder) {
        const slot = placeCompactRect(
          placedByPage[cand],
          cardW,
          cardH,
          rightWidth,
          usableHeight,
          COMPACT_GAP,
        );
        if (slot) {
          placedPage = cand;
          placedRect = slot;
          break;
        }
      }

      if (placedPage === -1 || !placedRect) {
        return null;
      }

      placedByPage[placedPage].push(placedRect);
      assignedByPage[placedPage].push({ card, rect: placedRect });
    }
  }

  // 自动压缩中间空白页，生成连续页码 0 .. N-1
  const nonEmptyPages = assignedByPage.filter((list) => list.length > 0);
  const nextLayouts = new Map<string, CardInstance["desktopLayout"]>();
  if (useFixedLeftPane && organizer && organizerLayout) {
    nextLayouts.set(organizer.id, organizerLayout);
  }

  nonEmptyPages.forEach((items, compactPageIdx) => {
    for (const { card, rect } of items) {
      const screenX = rightLeft + rect.x;
      const screenY = topInset + rect.y;
      nextLayouts.set(card.id, {
        ...card.desktopLayout,
        page: compactPageIdx,
        xPct: Number((screenX / vpW).toFixed(4)),
        yPct: Number((screenY / vpH).toFixed(4)),
        canvasY: screenY,
        width: rect.width,
        height: rect.height,
      });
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
  };
}

/**
 * 经典主题（A/B/C 等 `classic-bento`）推荐布局与标准尺寸恢复纯函数：
 * 1. 保留并放大左侧桌面整理区（约 46% 宽），右侧双列标准尺寸展示工具/待办/随笔/剪贴板/命令台；
 * 2. 将极简雪镜主题留下的超窄贴纸尺寸恢复为标准可读尺寸；
 * 3. 自动暂时隐藏仅用于雪镜主题的 `desktop-clock` 时钟卡片（保留数据，切回 D 时可自动恢复）。
 */
export function arrangeClassicBentoLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
): { cards: CardInstance[]; pageCount: number } | null {
  const insets = resolveSafeInsets(safeInsets);
  const vpW = Math.max(320, Math.round(vp.width));
  const vpH = Math.max(240, Math.round(vp.height));
  const usableH = Math.max(COMPACT_MIN_CARD_H, vpH - insets.top - insets.bottom);
  const snap16 = (val: number) => Math.max(16, Math.round(val / 16) * 16);
  const clamp = (val: number, min: number, max: number) =>
    Math.max(min, Math.min(max, val));

  const hasOrganizer = cards.some(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const useLeftPane = hasOrganizer && vpW >= 960;
  const leftW = snap16(clamp(vpW * 0.46, 448, Math.max(448, vpW - 560)));
  const leftH = snap16(clamp(usableH, 480, usableH));
  const rightAvailW = Math.max(
    COMPACT_MIN_CARD_W,
    vpW - (useLeftPane ? insets.left + leftW + COMPACT_GAP : insets.left) - insets.right,
  );
  const colW = snap16(clamp((rightAvailW - COMPACT_GAP) / 2, 240, 380));

  const normalized = cards.map((card) => {
    const key = card.pluginTypeId ?? card.kind;
    if (key === "desktop-clock") {
      return card.hidden ? card : { ...card, hidden: true };
    }
    if (card.hidden || card.appearanceVariant === "compact") {
      return card;
    }

    let nextW = card.desktopLayout.width;
    let nextH = card.desktopLayout.height;
    if (key === "desktop-organizer") {
      nextW = leftW;
      nextH = leftH;
    } else if (key === "todo-list") {
      nextW = colW;
      nextH = snap16(clamp(vpH * 0.37, 256, 336));
    } else if (key === "container") {
      nextW = colW;
      nextH = snap16(clamp(vpH * 0.48, 288, 416));
    } else if (key === "notes") {
      nextW = colW;
      nextH = snap16(clamp(vpH * 0.27, 224, 304));
    } else if (key === "clipboard-history") {
      nextW = colW;
      nextH = snap16(clamp(vpH * 0.27, 224, 304));
    } else if (key === "quick-commands") {
      nextW = Math.min(rightAvailW, Math.max(colW, 304));
      nextH = 272;
    } else if (key === "mail") {
      nextW = Math.min(rightAvailW, Math.max(colW, 336));
      nextH = 352;
    } else {
      nextW = Math.min(
        rightAvailW,
        Math.max(colW, card.desktopLayout.width < 240 ? colW : card.desktopLayout.width),
      );
      nextH = Math.min(
        usableH,
        Math.max(224, card.desktopLayout.height < 180 ? 240 : card.desktopLayout.height),
      );
    }

    if (nextW === card.desktopLayout.width && nextH === card.desktopLayout.height) {
      return card;
    }
    return {
      ...card,
      desktopLayout: { ...card.desktopLayout, width: nextW, height: nextH },
    };
  });

  return arrangeCompactPagedLayout(normalized, vp, insets);
}

/**
 * 极简贴纸环绕布局（Theme Pack v3 `minimal-symmetric` 预设）：
 * 左侧整理卡收紧高度消除大面积留白；右侧对齐圆形时钟、轻量化待办、邮箱胶囊条与命令胶囊带，留白中央视景。
 */
export function arrangeMinimalSymmetricLayout(
  cards: readonly CardInstance[],
  vp: { width: number; height: number },
  safeInsets?: SafeInsets,
): { cards: CardInstance[]; pageCount: number } | null {
  const insets = resolveSafeInsets({
    top: safeInsets?.top ?? 116,
    bottom: safeInsets?.bottom ?? 76,
    left: safeInsets?.left ?? 28,
    right: safeInsets?.right ?? 28,
  });
  const vpW = Math.max(320, Math.round(vp.width));
  const vpH = Math.max(240, Math.round(vp.height));
  const usableH = Math.max(COMPACT_MIN_CARD_H, vpH - insets.top - insets.bottom);
  const viewportKey = `${vpW}x${vpH}`;

  // 对非强制 standard 的卡片应用统一和谐的右脊（396px）与左整理区（440×408，窄屏自适夹取）建议尺寸
  const RIGHT_SPINE_W = 396;
  const ORG_TARGET_W = Math.min(
    440,
    Math.max(340, vpW - insets.left - insets.right - RIGHT_SPINE_W - 64),
  );
  const normalized = cards.map((card) => {
    if (card.hidden || card.appearanceVariant === "standard") return card;
    const key = card.pluginTypeId ?? card.kind;
    let nextW = card.desktopLayout.width;
    let nextH = card.desktopLayout.height;
    if (key === "desktop-clock") {
      nextW = 192;
      nextH = 192;
    } else if (key === "vault") {
      nextW = 192;
      nextH = 192;
    } else if (key === "mail") {
      nextW = RIGHT_SPINE_W;
      nextH = 56;
    } else if (key === "quick-commands") {
      nextW = RIGHT_SPINE_W;
      nextH = 56;
    } else if (key === "todo-list") {
      nextW = RIGHT_SPINE_W;
      nextH = 220;
    } else if (key === "desktop-organizer") {
      nextW = ORG_TARGET_W;
      nextH = Math.min(408, usableH);
    } else {
      nextW = RIGHT_SPINE_W;
      nextH = Math.min(220, Math.max(196, nextH || 196));
    }
    if (nextW === card.desktopLayout.width && nextH === card.desktopLayout.height) {
      return card;
    }
    return {
      ...card,
      desktopLayout: { ...card.desktopLayout, width: nextW, height: nextH },
    };
  });

  const compact = arrangeCompactPagedLayout(normalized, vp, insets, {
    disableSplitPane: true,
  });
  if (!compact) return null;

  const organizerCards = compact.cards.filter(
    (c) => !c.hidden && c.pluginTypeId === "desktop-organizer",
  );
  const organizerIds = new Set(organizerCards.map((c) => c.id));
  const adjusted = [...compact.cards];
  const rightAreaCards = adjusted.filter((c) => !c.hidden && !organizerIds.has(c.id));

  // Page 0 左区整理卡（非锁定分界，可自由移动/翻页）+ 右侧 396px 对齐视觉脊线
  const page0Cards = rightAreaCards.filter((c) => (c.desktopLayout.page ?? 0) === 0);
  const firstOrganizer = organizerCards[0];
  const leftAnchorW = firstOrganizer ? Math.min(ORG_TARGET_W, vpW - insets.left - insets.right) : 0;
  const organizerRight = firstOrganizer ? insets.left + leftAnchorW : insets.left;
  const rightAvailW = vpW - organizerRight - COMPACT_GAP - insets.right;

  const updates = new Map<string, CardInstance["desktopLayout"]>();
  if (organizerCards.length > 0 && vpW >= 960) {
    let leftY = insets.top;
    let leftPage = 0;
    for (const orgCard of organizerCards) {
      const h = orgCard.desktopLayout.height;
      if (leftY + h > vpH - insets.bottom && leftPage < MAX_DESKTOP_PAGES - 1) {
        leftPage += 1;
        leftY = insets.top;
      }
      updates.set(orgCard.id, {
        ...orgCard.desktopLayout,
        page: leftPage,
        xPct: Number((insets.left / vpW).toFixed(4)),
        yPct: Number((leftY / vpH).toFixed(4)),
        canvasY: leftY,
        width: leftAnchorW,
      });
      leftY += h + 12;
    }
  }

  if (page0Cards.length > 0 && rightAvailW >= RIGHT_SPINE_W) {
    const clockCard = page0Cards.find((c) => (c.pluginTypeId ?? c.kind) === "desktop-clock");
    const vaultCard = page0Cards.find(
      (c) => (c.pluginTypeId ?? c.kind) === "vault" && c.appearanceVariant !== "standard",
    );
    const pairSideBySide = Boolean(
      clockCard &&
        vaultCard &&
        rightAvailW >= clockCard.desktopLayout.width + 12 + vaultCard.desktopLayout.width,
    );

    let cursorY = insets.top;

    if (pairSideBySide && clockCard && vaultCard) {
      const spineX = Math.max(organizerRight + COMPACT_GAP, vpW - RIGHT_SPINE_W - insets.right);
      const vaultSide = clockCard.desktopLayout.height;
      const vaultX = spineX + clockCard.desktopLayout.width + 12;
      updates.set(clockCard.id, {
        ...clockCard.desktopLayout,
        page: 0,
        xPct: Number((spineX / vpW).toFixed(4)),
        yPct: Number((cursorY / vpH).toFixed(4)),
        canvasY: cursorY,
      });
      updates.set(vaultCard.id, {
        ...vaultCard.desktopLayout,
        page: 0,
        xPct: Number((vaultX / vpW).toFixed(4)),
        yPct: Number((cursorY / vpH).toFixed(4)),
        canvasY: cursorY,
        width: vaultSide,
        height: vaultSide,
      });
      cursorY += clockCard.desktopLayout.height + 12;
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

    let overflowPage = Math.max(1, compact.pageCount - 1);
    let overflowCursorY = insets.top;

    for (const card of remainingPage0) {
      const key = card.pluginTypeId ?? card.kind;
      const w =
        key === "desktop-clock" ||
        (key === "vault" && card.appearanceVariant !== "standard")
          ? card.desktopLayout.width
          : RIGHT_SPINE_W;
      const h = card.desktopLayout.height;
      const spineX = Math.max(organizerRight + COMPACT_GAP, vpW - w - insets.right);
      if (cursorY + h <= vpH - insets.bottom) {
        updates.set(card.id, {
          ...card.desktopLayout,
          page: 0,
          xPct: Number((spineX / vpW).toFixed(4)),
          yPct: Number((cursorY / vpH).toFixed(4)),
          canvasY: cursorY,
          width: w,
        });
        cursorY += h + 12;
      } else {
        // 第 1 页右侧放不下，安全溢出到下一页靠右对齐同一视觉脊线
        if (overflowCursorY + h > vpH - insets.bottom && overflowPage < MAX_DESKTOP_PAGES - 1) {
          overflowPage += 1;
          overflowCursorY = insets.top;
        }
        updates.set(card.id, {
          ...card.desktopLayout,
          page: Math.min(MAX_DESKTOP_PAGES - 1, overflowPage),
          xPct: Number((spineX / vpW).toFixed(4)),
          yPct: Number((overflowCursorY / vpH).toFixed(4)),
          canvasY: overflowCursorY,
          width: w,
        });
        overflowCursorY += h + 12;
      }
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
    };
  }

  return compact;
}
