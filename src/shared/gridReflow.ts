// 桌面节距栅格实时碰撞避让（Push-Aside Reflow）与缩放硬阻挡纯函数引擎
// 基于基准快照无状态推演：拖离即归位、严守 GAP=16px 间距、绝不缩小任何卡片尺寸。
import {
  buildGridDesktopRect,
  computeGridFrame,
  GAP,
  isSpanFree,
  markSpanOccupied,
  PITCH,
  pxToSpanCeil,
  sanitizeSpan,
  spanToPx,
  type GridFrame,
  type SafeInsets,
} from "./layoutTokens";
import { resolveCardPage } from "./pagination";
import type { CardInstance, DesktopRect } from "./types";

export interface GridBox {
  id: string;
  col: number;
  row: number;
  colSpan: number;
  rowSpan: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

/** 判断两个栅格矩形是否重叠（相邻紧贴不算重叠，因跨度本身已预扣 GAP） */
export function gridBoxesOverlap(
  a: Pick<GridBox, "col" | "row" | "colSpan" | "rowSpan">,
  b: Pick<GridBox, "col" | "row" | "colSpan" | "rowSpan">,
): boolean {
  return (
    a.col < b.col + b.colSpan &&
    a.col + a.colSpan > b.col &&
    a.row < b.row + b.rowSpan &&
    a.row + a.rowSpan > b.row
  );
}

/** 从卡片的 DesktopRect 与当前 GridFrame 提取规范化栅格框（优先用当前像素位置对齐，避免过期 col/row 失配） */
export function extractCardGridBox(
  card: Pick<CardInstance, "id" | "desktopLayout">,
  frame: GridFrame,
  options?: {
    minCol?: number;
    maxColExclusive?: number;
    pageWidthPx?: number;
    paneLeftPx?: number;
  },
): GridBox {
  const dl = card.desktopLayout;
  const minCol = Math.max(0, options?.minCol ?? 0);
  const maxColEx = Math.min(frame.cols, options?.maxColExclusive ?? frame.cols);
  const colSpan = Math.min(
    frame.cols,
    sanitizeSpan(dl.colSpan) ?? pxToSpanCeil(dl.width || spanToPx(8)),
  );
  const rowSpan = Math.min(
    frame.rows,
    sanitizeSpan(dl.rowSpan) ?? pxToSpanCeil(dl.height || spanToPx(7)),
  );

  // 兼容未显式写入 page 的旧版横向全局坐标
  let screenX = Number.isFinite(dl.xPct) ? dl.xPct * frame.viewportWidth : frame.originX;
  if (dl.page === undefined && options?.pageWidthPx && options.pageWidthPx > 0) {
    const paneLeft = options.paneLeftPx ?? 0;
    if (screenX >= paneLeft - 0.5) {
      const p = Math.max(
        0,
        Math.floor((screenX - paneLeft + 0.5) / options.pageWidthPx),
      );
      screenX = paneLeft + Math.max(0, screenX - paneLeft - p * options.pageWidthPx);
    }
  }
  const rawY = dl.canvasY ?? dl.yPct * frame.viewportHeight;
  const screenY = Number.isFinite(rawY) ? rawY : frame.originY;

  const rawCol = Math.round((screenX - frame.originX) / PITCH);
  const rawRow = Math.round((screenY - frame.originY) / PITCH);
  const maxCol = Math.max(minCol, maxColEx - colSpan);
  const maxRow = Math.max(0, frame.rows - rowSpan);

  return {
    id: card.id,
    col: Math.max(minCol, Math.min(maxCol, rawCol)),
    row: Math.max(0, Math.min(maxRow, rawRow)),
    colSpan,
    rowSpan,
  };
}

/** 计算右栏在整页栅格中的最小可用列（若无左栏固定区则为 0；先取整以消除 xPct 6 位小数舍入误差） */
export function resolveRightPaneMinCol(
  frame: GridFrame,
  paneLeftPx: number,
): number {
  if (!Number.isFinite(paneLeftPx) || !(paneLeftPx > 0)) {
    return 0;
  }
  return Math.max(
    0,
    Math.min(
      frame.cols,
      Math.ceil((Math.round(paneLeftPx) + GAP - frame.originX) / PITCH),
    ),
  );
}

/** 在给定占用矩阵内寻找离卡片基准位置最近的空闲槽位，平局时倾向顺着推开方向或同行/同列滑出 */
function findNearestFreeGridSlot(
  occ: Uint8Array,
  cols: number,
  rows: number,
  colSpan: number,
  rowSpan: number,
  origin: { col: number; row: number },
  minCol: number,
  maxColEx: number,
  pushHint?: { colDir: number; rowDir: number },
): { col: number; row: number } | null {
  const maxCol = maxColEx - colSpan;
  const maxRow = rows - rowSpan;
  if (maxCol < minCol || maxRow < 0) {
    return null;
  }

  let best: { col: number; row: number; score: number } | null = null;
  for (let r = 0; r <= maxRow; r += 1) {
    for (let c = minCol; c <= maxCol; c += 1) {
      if (!isSpanFree(occ, cols, c, r, colSpan, rowSpan)) {
        continue;
      }
      const dc = c - origin.col;
      const dr = r - origin.row;
      // 曼哈顿距离为主权重，保证最小位移就近避让
      let score = (Math.abs(dc) + Math.abs(dr)) * 10;
      // 同行或同列微奖：优先沿轴线直滑，减少斜向跳跃感
      if (dc === 0 || dr === 0) {
        score -= 0.8;
      }
      // 顺应拖拽/推开方向打破等距平局
      if (pushHint) {
        if (pushHint.colDir !== 0 && Math.sign(dc) === Math.sign(pushHint.colDir)) {
          score -= 0.5;
        }
        if (pushHint.rowDir !== 0 && Math.sign(dr) === Math.sign(pushHint.rowDir)) {
          score -= 0.5;
        }
      }
      // 轻微偏好靠上、靠左，保证多解时完全确定性
      score += r * 0.001 + c * 0.0001;
      if (best === null || score < best.score) {
        best = { col: c, row: r, score };
      }
    }
  }
  return best ? { col: best.col, row: best.row } : null;
}

/**
 * 阶段 1：最小扰动避让——仅移动直接与拖动卡重叠的卡片，其余邻居原地不动。
 * 拖动卡腾出的旧位置自动空出，因此拖到邻居位置上时会极其自然地与对方互换或滑开。
 */
function tryMinimalDisplace(
  frame: GridFrame,
  getPeerMinCol: (box: GridBox) => number,
  maxColEx: number,
  movedBox: GridBox,
  peers: readonly GridBox[],
  pushHint: { colDir: number; rowDir: number },
): Map<string, GridBox> | null {
  const colliders: GridBox[] = [];
  const stationary: GridBox[] = [];
  for (const peer of peers) {
    if (gridBoxesOverlap(movedBox, peer) || peer.col < getPeerMinCol(peer)) {
      colliders.push(peer);
    } else {
      stationary.push(peer);
    }
  }

  const occ = new Uint8Array(frame.cols * frame.rows);
  markSpanOccupied(occ, frame.cols, movedBox.col, movedBox.row, movedBox.colSpan, movedBox.rowSpan, frame.rows);
  for (const box of stationary) {
    markSpanOccupied(occ, frame.cols, box.col, box.row, box.colSpan, box.rowSpan, frame.rows);
  }

  // 先安置大面积冲突卡，提高碎片空位命中率
  const sortedColliders = [...colliders].sort(
    (a, b) => b.colSpan * b.rowSpan - a.colSpan * a.rowSpan || a.row - b.row || a.col - b.col,
  );

  const placed = new Map<string, GridBox>();
  for (const box of stationary) {
    placed.set(box.id, box);
  }

  for (const box of sortedColliders) {
    const slot = findNearestFreeGridSlot(
      occ,
      frame.cols,
      frame.rows,
      box.colSpan,
      box.rowSpan,
      { col: box.col, row: box.row },
      getPeerMinCol(box),
      maxColEx,
      pushHint,
    );
    if (!slot) {
      return null;
    }
    markSpanOccupied(occ, frame.cols, slot.col, slot.row, box.colSpan, box.rowSpan, frame.rows);
    placed.set(box.id, { ...box, col: slot.col, row: slot.row });
  }

  return placed;
}

/**
 * 阶段 2：级联推挤（Cascade Push）——当直接撞到的卡片旁边还有邻居时，沿最小位移方向顺推整排卡片。
 */
function tryCascadePush(
  frame: GridFrame,
  getPeerMinCol: (box: GridBox) => number,
  maxColEx: number,
  movedBox: GridBox,
  peers: readonly GridBox[],
): Map<string, GridBox> | null {
  const working = new Map<string, GridBox>();
  for (const peer of peers) {
    working.set(peer.id, { ...peer });
  }
  const locked = new Set<string>([movedBox.id]);
  const allBoxes = () => [movedBox, ...working.values()];

  const queue: GridBox[] = [movedBox];
  const maxIterations = Math.max(16, peers.length * 6);
  let iter = 0;

  while (queue.length > 0 && iter < maxIterations) {
    iter += 1;
    const pusher = queue.shift()!;
    const overlapping = [...working.values()]
      .filter((item) => !locked.has(item.id) && gridBoxesOverlap(pusher, item))
      .sort((a, b) => a.row - b.row || a.col - b.col);

    for (const victim of overlapping) {
      const victimMinCol = getPeerMinCol(victim);
      // 生成 4 个紧贴 pusher 外的候选位置（下 / 右 / 上 / 左），选合法且位移最小、连带碰撞最少的
      const candidates: Array<{ col: number; row: number }> = [
        { col: victim.col, row: pusher.row + pusher.rowSpan },
        { col: pusher.col + pusher.colSpan, row: victim.row },
        { col: victim.col, row: pusher.row - victim.rowSpan },
        { col: pusher.col - victim.colSpan, row: victim.row },
      ].filter(
        (pos) =>
          pos.col >= victimMinCol &&
          pos.col + victim.colSpan <= maxColEx &&
          pos.row >= 0 &&
          pos.row + victim.rowSpan <= frame.rows,
      );

      let chosen: { col: number; row: number; score: number } | null = null;
      const snapshotBoxes = allBoxes();
      for (const cand of candidates) {
        const nextBox: GridBox = { ...victim, col: cand.col, row: cand.row };
        // 绝不能撞回已经锁定的上游卡片或拖动卡本身
        const hitsLocked = snapshotBoxes.some(
          (other) =>
            other.id !== victim.id &&
            locked.has(other.id) &&
            gridBoxesOverlap(nextBox, other),
        );
        if (hitsLocked) {
          continue;
        }
        const secondaryHits = snapshotBoxes.filter(
          (other) =>
            other.id !== victim.id &&
            !locked.has(other.id) &&
            gridBoxesOverlap(nextBox, other),
        ).length;
        const dist = Math.abs(cand.col - victim.col) + Math.abs(cand.row - victim.row);
        const score = secondaryHits * 100 + dist * 10;
        if (chosen === null || score < chosen.score) {
          chosen = { col: cand.col, row: cand.row, score };
        }
      }

      if (!chosen) {
        return null;
      }
      const nextVictim: GridBox = { ...victim, col: chosen.col, row: chosen.row };
      working.set(victim.id, nextVictim);
      locked.add(victim.id);
      queue.push(nextVictim);
    }
  }

  // 最终全量校验：确认任意两张卡无任何重叠，且所有邻居均满足各自列下界约束
  for (const box of working.values()) {
    if (box.col < getPeerMinCol(box)) {
      return null;
    }
  }
  const finalList = [movedBox, ...working.values()];
  for (let i = 0; i < finalList.length; i += 1) {
    for (let j = i + 1; j < finalList.length; j += 1) {
      if (gridBoxesOverlap(finalList[i], finalList[j])) {
        return null;
      }
    }
  }
  return working;
}

/**
 * 阶段 3：全局保序近邻重装兜底——锁定拖动卡不动，其余卡片按“先大卡/远离拖动卡优先”依次就近找空位。
 */
function tryGlobalNearestRepack(
  frame: GridFrame,
  getPeerMinCol: (box: GridBox) => number,
  maxColEx: number,
  movedBox: GridBox,
  peers: readonly GridBox[],
  pushHint: { colDir: number; rowDir: number },
): Map<string, GridBox> | null {
  const occ = new Uint8Array(frame.cols * frame.rows);
  markSpanOccupied(occ, frame.cols, movedBox.col, movedBox.row, movedBox.colSpan, movedBox.rowSpan, frame.rows);

  // 未直接碰撞的卡片优先保原位，再放冲突卡，大卡先放避免碎片化
  const ordered = [...peers].sort((a, b) => {
    const aHit = gridBoxesOverlap(movedBox, a) || a.col < getPeerMinCol(a) ? 1 : 0;
    const bHit = gridBoxesOverlap(movedBox, b) || b.col < getPeerMinCol(b) ? 1 : 0;
    if (aHit !== bHit) return aHit - bHit;
    return b.colSpan * b.rowSpan - a.colSpan * a.rowSpan || a.row - b.row || a.col - b.col;
  });

  const placed = new Map<string, GridBox>();
  for (const box of ordered) {
    const slot = findNearestFreeGridSlot(
      occ,
      frame.cols,
      frame.rows,
      box.colSpan,
      box.rowSpan,
      { col: box.col, row: box.row },
      getPeerMinCol(box),
      maxColEx,
      pushHint,
    );
    if (!slot) {
      return null;
    }
    markSpanOccupied(occ, frame.cols, slot.col, slot.row, box.colSpan, box.rowSpan, frame.rows);
    placed.set(box.id, { ...box, col: slot.col, row: slot.row });
  }
  return placed;
}

export interface ResolveDragCollisionOptions {
  /** 目标页码（0-based） */
  targetPage: number;
  /** 安全边距（含顶部环境时钟/底部胶囊控制岛） */
  safeInsets?: SafeInsets;
  /** 左侧固定区卡片 ID 集合（不与右栏卡片混排） */
  fixedCardIds?: ReadonlySet<string>;
  /** 右栏分页视口左边界（px，无左栏时为 0） */
  paneLeftPx?: number;
  /** 单页宽度（兼容旧无 page 卡片推算页码） */
  pageWidthPx?: number;
  /** 若为 true，同步写入对应视口的 desktopLayoutsByViewport 档案 */
  updateViewportProfile?: boolean;
}

export interface ResolveDragCollisionResult {
  /** true = 本页可无重叠放下（已挤开冲突卡）；false = 本页实在挤不下 */
  ok: boolean;
  /** ok=true 时为完整避让后的新卡片数组；ok=false 时原样返回 baseCards */
  cards: CardInstance[];
  /** 拖动卡归一化后的最终几何（仅 ok=true 有意义） */
  movedLayout?: DesktopRect;
  /** 本次实际发生位置变动的邻居卡片 ID 列表 */
  displacedIds: string[];
}

/**
 * 桌面卡片拖动实时碰撞避让纯函数：
 * - 始终以拖动开始前的 `baseCards` 为基准推演，因此拖走再移回时被挤开的卡片会自动还原原位；
 * - 优先最小扰动就近避让 → 级联推挤 → 全局近邻重装；
 * - 本页实在放不下时返回 `ok: false`，交由调用方提示并在松手时弹回原位。
 */
export function resolveDragCollision(
  baseCards: readonly CardInstance[],
  movedCardId: string,
  desiredLayout: DesktopRect,
  vp: ViewportSize,
  options: ResolveDragCollisionOptions,
): ResolveDragCollisionResult {
  const baseArray = [...baseCards];
  const movedCard = baseCards.find((c) => c.id === movedCardId);
  if (!movedCard) {
    return { ok: false, cards: baseArray, displacedIds: [] };
  }

  const frame = computeGridFrame(vp, options.safeInsets);
  const fixedIds = options.fixedCardIds ?? new Set<string>();
  const isMovedFixed = fixedIds.has(movedCardId);
  const paneLeftPx = options.paneLeftPx ?? 0;
  const pageWidthPx = Math.max(320, options.pageWidthPx ?? frame.viewportWidth - paneLeftPx);

  // 右栏分页卡片受限在左栏右侧列区间；左栏整理卡或无分栏模式使用全屏栅格列
  const rightPaneMinCol = paneLeftPx > 0 ? resolveRightPaneMinCol(frame, paneLeftPx) : 0;
  const minCol = !isMovedFixed ? rightPaneMinCol : 0;
  const maxColEx = frame.cols;

  const colSpan =
    sanitizeSpan(desiredLayout.colSpan) ??
    pxToSpanCeil(desiredLayout.width || movedCard.desktopLayout.width);
  const rowSpan =
    sanitizeSpan(desiredLayout.rowSpan) ??
    pxToSpanCeil(desiredLayout.height || movedCard.desktopLayout.height);

  if (colSpan > maxColEx - minCol || rowSpan > frame.rows) {
    return { ok: false, cards: baseArray, displacedIds: [] };
  }

  const targetScreenX = desiredLayout.xPct * frame.viewportWidth;
  const targetScreenY = desiredLayout.canvasY ?? desiredLayout.yPct * frame.viewportHeight;
  const targetCol = Math.max(
    minCol,
    Math.min(maxColEx - colSpan, Math.round((targetScreenX - frame.originX) / PITCH)),
  );
  const targetRow = Math.max(
    0,
    Math.min(frame.rows - rowSpan, Math.round((targetScreenY - frame.originY) / PITCH)),
  );
  const movedBox: GridBox = {
    id: movedCardId,
    col: targetCol,
    row: targetRow,
    colSpan,
    rowSpan,
  };

  // 收集目标页内参与碰撞避让的其他可见卡片
  const pageOf = (card: CardInstance) =>
    resolveCardPage(card, frame.viewportWidth, paneLeftPx, pageWidthPx);
  const peerCards = baseCards.filter((card) => {
    if (card.hidden || card.id === movedCardId) return false;
    // 左栏固定整理卡不参与右栏分页避让；移动左栏固定卡时避开同页其他可见卡
    if (!isMovedFixed && fixedIds.has(card.id)) return false;
    return pageOf(card) === options.targetPage;
  });

  const peerBoxes = peerCards.map((card) =>
    extractCardGridBox(card, frame, {
      minCol: fixedIds.has(card.id) ? 0 : rightPaneMinCol,
      maxColExclusive: maxColEx,
      paneLeftPx,
      pageWidthPx,
    }),
  );

  // 当拖动左栏固定卡时，右栏非固定分页卡的避让列下界仍受左栏右边界约束，绝不挤入左栏区
  const nonFixedPeerMinCol =
    paneLeftPx > 0
      ? isMovedFixed
        ? Math.min(maxColEx, Math.max(movedBox.col + movedBox.colSpan, rightPaneMinCol))
        : rightPaneMinCol
      : 0;
  const getPeerMinCol = (box: GridBox) =>
    fixedIds.has(box.id) ? 0 : nonFixedPeerMinCol;

  // 计算拖拽方向作为平局偏向提示（若源卡原本在同页）
  const baseMovedPage = pageOf(movedCard);
  const baseMovedBox =
    baseMovedPage === options.targetPage
      ? extractCardGridBox(movedCard, frame, {
          minCol: isMovedFixed ? 0 : rightPaneMinCol,
          maxColExclusive: maxColEx,
          paneLeftPx,
          pageWidthPx,
        })
      : movedBox;
  // 若把 A 往右推到 B 上，B 倾向往反方向（左，补 A 的旧位）或沿顺推方向让位，这里优先顺应拖拽方向微偏
  const pushHint = {
    colDir: movedBox.col - baseMovedBox.col,
    rowDir: movedBox.row - baseMovedBox.row,
  };

  // 无碰撞且所有邻居均在合法列区间内时走快速通道：不惊动任何邻居
  const hasCollision = peerBoxes.some(
    (peer) => gridBoxesOverlap(movedBox, peer) || peer.col < getPeerMinCol(peer),
  );
  let solvedPeers: Map<string, GridBox> | null = null;
  if (!hasCollision) {
    solvedPeers = new Map(peerBoxes.map((b) => [b.id, b]));
  } else {
    solvedPeers =
      tryMinimalDisplace(frame, getPeerMinCol, maxColEx, movedBox, peerBoxes, pushHint) ??
      tryCascadePush(frame, getPeerMinCol, maxColEx, movedBox, peerBoxes) ??
      tryGlobalNearestRepack(frame, getPeerMinCol, maxColEx, movedBox, peerBoxes, pushHint);
  }

  if (!solvedPeers) {
    return { ok: false, cards: baseArray, displacedIds: [] };
  }

  const viewportKey = `${frame.viewportWidth}x${frame.viewportHeight}`;
  const peerOrigMap = new Map(peerBoxes.map((b) => [b.id, b]));
  const displacedIds: string[] = [];

  const movedRectRaw = buildGridDesktopRect(desiredLayout, frame, {
    page: options.targetPage,
    col: movedBox.col,
    row: movedBox.row,
    colSpan: movedBox.colSpan,
    rowSpan: movedBox.rowSpan,
  });
  // 严格保留拖动卡自身尺寸（防止兼容旧尺寸卡片在拖动时意外变宽/变高）
  const movedLayout: DesktopRect = {
    ...movedRectRaw,
    width: desiredLayout.width || movedRectRaw.width,
    height: desiredLayout.height || movedRectRaw.height,
  };

  const nextCards = baseCards.map((card) => {
    if (card.id === movedCardId) {
      return {
        ...card,
        desktopLayout: movedLayout,
        ...(options.updateViewportProfile
          ? {
              desktopLayoutsByViewport: {
                ...(card.desktopLayoutsByViewport ?? {}),
                [viewportKey]: { ...movedLayout },
              },
            }
          : {}),
      };
    }

    const nextBox = solvedPeers!.get(card.id);
    const origBox = peerOrigMap.get(card.id);
    if (!nextBox || !origBox) {
      return card;
    }
    if (nextBox.col === origBox.col && nextBox.row === origBox.row) {
      return card;
    }

    displacedIds.push(card.id);
    const nextRectRaw = buildGridDesktopRect(card.desktopLayout, frame, {
      page: options.targetPage,
      col: nextBox.col,
      row: nextBox.row,
      colSpan: nextBox.colSpan,
      rowSpan: nextBox.rowSpan,
    });
    const nextRect: DesktopRect = {
      ...nextRectRaw,
      width: card.desktopLayout.width || nextRectRaw.width,
      height: card.desktopLayout.height || nextRectRaw.height,
    };
    return {
      ...card,
      desktopLayout: nextRect,
      ...(options.updateViewportProfile
        ? {
            desktopLayoutsByViewport: {
              ...(card.desktopLayoutsByViewport ?? {}),
              [viewportKey]: { ...nextRect },
            },
          }
        : {}),
    };
  });

  return {
    ok: true,
    cards: nextCards,
    movedLayout,
    displacedIds,
  };
}

export interface ClampResizeInput {
  /** 正在缩放的卡片左上角栅格坐标 */
  origin: { col: number; row: number };
  /** 上一帧已确认合法的跨度 */
  prevSpan: { colSpan: number; rowSpan: number };
  /** 本帧鼠标期望的跨度 */
  desiredSpan: { colSpan: number; rowSpan: number };
  /** 最小/最大跨度边界 */
  minSpan: { colSpan: number; rowSpan: number };
  maxSpan: { colSpan: number; rowSpan: number };
  /** 同页其他可见卡片的栅格框 */
  peers: readonly Pick<GridBox, "col" | "row" | "colSpan" | "rowSpan">[];
}

/**
 * 右下角拖拽缩放硬阻挡纯函数：
 * - 碰到邻居卡片时在碰撞轴精准卡停（保留 GAP=16px），另一条无障碍轴仍可自由拉大；
 * - 若卡片本身处于历史重叠状态，允许向缩小方向调整而不被锁死。
 */
export function clampResizeAgainstPeers(
  input: ClampResizeInput,
): { colSpan: number; rowSpan: number } {
  const { origin, prevSpan, minSpan, maxSpan, peers } = input;
  const targetCol = Math.max(
    minSpan.colSpan,
    Math.min(maxSpan.colSpan, input.desiredSpan.colSpan),
  );
  const targetRow = Math.max(
    minSpan.rowSpan,
    Math.min(maxSpan.rowSpan, input.desiredSpan.rowSpan),
  );

  const hitsAny = (cs: number, rs: number) =>
    peers.some((peer) =>
      gridBoxesOverlap(
        { col: origin.col, row: origin.row, colSpan: cs, rowSpan: rs },
        peer,
      ),
    );

  // 无碰撞直接放行
  if (!hitsAny(targetCol, targetRow)) {
    return { colSpan: targetCol, rowSpan: targetRow };
  }

  // 在给定另一轴跨度下，计算单轴可向右/向下延伸的最大不碰撞跨度
  const maxFreeColForRow = (rowSpan: number): number => {
    let limit = maxSpan.colSpan;
    for (const peer of peers) {
      const yOverlap =
        origin.row < peer.row + peer.rowSpan && origin.row + rowSpan > peer.row;
      if (yOverlap && peer.col >= origin.col + minSpan.colSpan) {
        limit = Math.min(limit, peer.col - origin.col);
      }
    }
    return Math.max(minSpan.colSpan, Math.min(targetCol, limit));
  };

  const maxFreeRowForCol = (colSpan: number): number => {
    let limit = maxSpan.rowSpan;
    for (const peer of peers) {
      const xOverlap =
        origin.col < peer.col + peer.colSpan && origin.col + colSpan > peer.col;
      if (xOverlap && peer.row >= origin.row + minSpan.rowSpan) {
        limit = Math.min(limit, peer.row - origin.row);
      }
    }
    return Math.max(minSpan.rowSpan, Math.min(targetRow, limit));
  };

  // 方案 A：先沿横向最大限度推进，再沿纵向推进
  const colFirstC = maxFreeColForRow(Math.min(prevSpan.rowSpan, targetRow));
  const colFirstR = maxFreeRowForCol(colFirstC);

  // 方案 B：先沿纵向最大限度推进，再沿横向推进
  const rowFirstR = maxFreeRowForCol(Math.min(prevSpan.colSpan, targetCol));
  const rowFirstC = maxFreeColForRow(rowFirstR);

  const candidates: Array<{ colSpan: number; rowSpan: number }> = [];
  if (!hitsAny(colFirstC, colFirstR)) {
    candidates.push({ colSpan: colFirstC, rowSpan: colFirstR });
  }
  if (!hitsAny(rowFirstC, rowFirstR)) {
    candidates.push({ colSpan: rowFirstC, rowSpan: rowFirstR });
  }
  if (!hitsAny(targetCol, prevSpan.rowSpan)) {
    candidates.push({ colSpan: targetCol, rowSpan: prevSpan.rowSpan });
  }
  if (!hitsAny(prevSpan.colSpan, targetRow)) {
    candidates.push({ colSpan: prevSpan.colSpan, rowSpan: targetRow });
  }

  if (candidates.length > 0) {
    // 选离用户鼠标期望尺寸最接近的合法组合
    candidates.sort((a, b) => {
      const distA = Math.abs(targetCol - a.colSpan) + Math.abs(targetRow - a.rowSpan);
      const distB = Math.abs(targetCol - b.colSpan) + Math.abs(targetRow - b.rowSpan);
      if (distA !== distB) return distA - distB;
      return b.colSpan * b.rowSpan - a.colSpan * a.rowSpan;
    });
    return candidates[0];
  }

  // 兼容极端旧数据（初始即重叠）：允许用户缩小卡片以摆脱重叠，但禁止继续放大加剧重叠
  if (targetCol <= prevSpan.colSpan && targetRow <= prevSpan.rowSpan) {
    return { colSpan: targetCol, rowSpan: targetRow };
  }
  return { colSpan: prevSpan.colSpan, rowSpan: prevSpan.rowSpan };
}
