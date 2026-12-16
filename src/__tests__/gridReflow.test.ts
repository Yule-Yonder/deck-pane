// 桌面网格实时碰撞避让与缩放硬阻挡单元测试
import { describe, expect, it } from "vitest";
import {
  clampResizeAgainstPeers,
  extractCardGridBox,
  gridBoxesOverlap,
  resolveDragCollision,
  resolveRightPaneMinCol,
} from "../shared/gridReflow";
import {
  buildGridDesktopRect,
  computeGridFrame,
  GAP,
  isSpanFree,
  markSpanOccupied,
  PITCH,
  spanToPx,
} from "../shared/layoutTokens";
import type { CardInstance } from "../shared/types";

const VP = { width: 1440, height: 900 };

function makeGridCard(
  id: string,
  grid: { page?: number; col: number; row: number; colSpan: number; rowSpan: number },
  vp = VP,
): CardInstance {
  const frame = computeGridFrame(vp);
  const desktopLayout = buildGridDesktopRect(
    { xPct: 0, yPct: 0, width: spanToPx(grid.colSpan), height: spanToPx(grid.rowSpan) },
    frame,
    {
      page: grid.page ?? 0,
      col: grid.col,
      row: grid.row,
      colSpan: grid.colSpan,
      rowSpan: grid.rowSpan,
    },
  );
  return {
    id,
    kind: "container",
    title: id,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    drawerOrder: 0,
    desktopLayout,
  };
}

function assertNoOverlapWithGap(cards: readonly CardInstance[], vp = VP) {
  const visible = cards.filter((c) => !c.hidden);
  for (let i = 0; i < visible.length; i += 1) {
    for (let j = i + 1; j < visible.length; j += 1) {
      const a = visible[i].desktopLayout;
      const b = visible[j].desktopLayout;
      if ((a.page ?? 0) !== (b.page ?? 0)) continue;
      const ax = Math.round(a.xPct * vp.width);
      const ay = Math.round(a.canvasY ?? a.yPct * vp.height);
      const bx = Math.round(b.xPct * vp.width);
      const by = Math.round(b.canvasY ?? b.yPct * vp.height);
      const separated =
        ax + a.width + GAP <= bx ||
        bx + b.width + GAP <= ax ||
        ay + a.height + GAP <= by ||
        by + b.height + GAP <= ay;
      expect(separated).toBe(true);
    }
  }
}

describe("resolveDragCollision（拖动实时避让）", () => {
  it("拖动到空白区域时不惊动任何邻居卡片", () => {
    const a = makeGridCard("a", { col: 0, row: 0, colSpan: 10, rowSpan: 8 });
    const b = makeGridCard("b", { col: 12, row: 0, colSpan: 10, rowSpan: 8 });
    const frame = computeGridFrame(VP);
    const target = buildGridDesktopRect(a.desktopLayout, frame, {
      page: 0,
      col: 0,
      row: 10,
      colSpan: 10,
      rowSpan: 8,
    });

    const res = resolveDragCollision([a, b], "a", target, VP, { targetPage: 0 });
    expect(res.ok).toBe(true);
    expect(res.displacedIds).toEqual([]);
    expect(res.cards.find((c) => c.id === "b")!.desktopLayout).toEqual(b.desktopLayout);
    assertNoOverlapWithGap(res.cards);
  });

  it("拖动压到邻居卡片时自动将邻居就近挤开，且保持 GAP=16px 与原始尺寸不变", () => {
    const a = makeGridCard("a", { col: 0, row: 0, colSpan: 10, rowSpan: 8 });
    const b = makeGridCard("b", { col: 10, row: 0, colSpan: 10, rowSpan: 8 });
    const frame = computeGridFrame(VP);
    const target = buildGridDesktopRect(a.desktopLayout, frame, {
      page: 0,
      col: 10,
      row: 0,
      colSpan: 10,
      rowSpan: 8,
    });

    const res = resolveDragCollision([a, b], "a", target, VP, { targetPage: 0 });
    expect(res.ok).toBe(true);
    expect(res.displacedIds).toContain("b");
    const nextA = res.cards.find((c) => c.id === "a")!;
    const nextB = res.cards.find((c) => c.id === "b")!;
    // 拖动卡停在目标位，被挤开的卡尺寸绝不被缩小
    expect(nextA.desktopLayout.col).toBe(10);
    expect(nextA.desktopLayout.row).toBe(0);
    expect(nextB.desktopLayout.width).toBe(b.desktopLayout.width);
    expect(nextB.desktopLayout.height).toBe(b.desktopLayout.height);
    assertNoOverlapWithGap(res.cards);
  });

  it("基于基准快照连续推演：拖过去挤开再移回空位时邻居自动归位", () => {
    const base = [
      makeGridCard("a", { col: 0, row: 0, colSpan: 10, rowSpan: 8 }),
      makeGridCard("b", { col: 10, row: 0, colSpan: 10, rowSpan: 8 }),
    ];
    const frame = computeGridFrame(VP);

    // 帧 1：拖到 b 位置，b 被挤开
    const overB = buildGridDesktopRect(base[0].desktopLayout, frame, {
      page: 0,
      col: 10,
      row: 0,
      colSpan: 10,
      rowSpan: 8,
    });
    const step1 = resolveDragCollision(base, "a", overB, VP, { targetPage: 0 });
    expect(step1.ok).toBe(true);
    expect(step1.displacedIds).toEqual(["b"]);

    // 帧 2：拖回原处（仍基于 base 推演），b 自动回到原位
    const backHome = buildGridDesktopRect(base[0].desktopLayout, frame, {
      page: 0,
      col: 0,
      row: 0,
      colSpan: 10,
      rowSpan: 8,
    });
    const step2 = resolveDragCollision(base, "a", backHome, VP, { targetPage: 0 });
    expect(step2.ok).toBe(true);
    expect(step2.displacedIds).toEqual([]);
    expect(step2.cards.find((c) => c.id === "b")!.desktopLayout.col).toBe(10);
    expect(step2.cards.find((c) => c.id === "b")!.desktopLayout.row).toBe(0);
  });

  it("整排紧凑排列时支持级联顺推，最终整页无重叠", () => {
    const tightVp = { width: 1024, height: 640 };
    const frame = computeGridFrame(tightVp);
    // 构造多张紧密相邻卡片
    const a = makeGridCard("a", { col: 0, row: 0, colSpan: 8, rowSpan: 8 }, tightVp);
    const b = makeGridCard("b", { col: 8, row: 0, colSpan: 8, rowSpan: 8 }, tightVp);
    const c = makeGridCard("c", { col: 16, row: 0, colSpan: 8, rowSpan: 8 }, tightVp);
    const d = makeGridCard("d", { col: 8, row: 8, colSpan: 8, rowSpan: 8 }, tightVp);

    const target = buildGridDesktopRect(a.desktopLayout, frame, {
      page: 0,
      col: 8,
      row: 0,
      colSpan: 8,
      rowSpan: 8,
    });

    const res = resolveDragCollision([a, b, c, d], "a", target, tightVp, {
      targetPage: 0,
    });
    expect(res.ok).toBe(true);
    assertNoOverlapWithGap(res.cards, tightVp);
  });

  it("本页彻底塞满无法容纳时返回 ok=false 并保留基准布局不变", () => {
    const smallVp = { width: 700, height: 500 };
    const frame = computeGridFrame(smallVp);
    // 两张卡几乎铺满整页（横向只够 2 列卡片，纵向只够 1 排）
    const halfCols = Math.floor(frame.cols / 2);
    const fullRows = frame.rows;
    const a = makeGridCard("a", { col: 0, row: 0, colSpan: halfCols, rowSpan: fullRows }, smallVp);
    const b = makeGridCard(
      "b",
      { col: halfCols, row: 0, colSpan: frame.cols - halfCols, rowSpan: fullRows },
      smallVp,
    );
    // 把 a 拖到正中间同时骑在两半位置上，b 宽度超过剩余两边任意一侧导致无解
    const midCol = Math.max(1, Math.floor((frame.cols - halfCols) / 2));
    const target = buildGridDesktopRect(a.desktopLayout, frame, {
      page: 0,
      col: midCol,
      row: 0,
      colSpan: halfCols,
      rowSpan: fullRows,
    });

    const res = resolveDragCollision([a, b], "a", target, smallVp, {
      targetPage: 0,
    });
    expect(res.ok).toBe(false);
    expect(res.cards).toEqual([a, b]);
  });

  it("分栏模式下拖动右栏卡片绝不侵入左栏固定区", () => {
    const frame = computeGridFrame(VP);
    const org = makeGridCard("org", { col: 0, row: 0, colSpan: 14, rowSpan: frame.rows });
    const paneLeftPx = Math.round(org.desktopLayout.xPct * VP.width) + org.desktopLayout.width;
    const minRightCol = resolveRightPaneMinCol(frame, paneLeftPx);

    const c1 = makeGridCard("c1", { col: minRightCol, row: 0, colSpan: 10, rowSpan: 8 });
    const c2 = makeGridCard("c2", { col: minRightCol + 10, row: 0, colSpan: 10, rowSpan: 8 });

    // 刻意尝试把 c2 往左拖到左栏内部
    const intoLeft = buildGridDesktopRect(c2.desktopLayout, frame, {
      page: 0,
      col: 2,
      row: 0,
      colSpan: 10,
      rowSpan: 8,
    });

    const res = resolveDragCollision([org, c1, c2], "c2", intoLeft, VP, {
      targetPage: 0,
      fixedCardIds: new Set(["org"]),
      paneLeftPx,
      pageWidthPx: VP.width - paneLeftPx,
    });
    expect(res.ok).toBe(true);
    for (const card of res.cards) {
      if (card.id === "org") continue;
      const box = extractCardGridBox(card, frame, { minCol: minRightCol });
      expect(box.col).toBeGreaterThanOrEqual(minRightCol);
    }
    assertNoOverlapWithGap(res.cards);
  });
});

describe("clampResizeAgainstPeers（右下角缩放硬阻挡）", () => {
  it("向右拉大撞到右侧邻居时横向卡停，同时纵向仍可自由拉大", () => {
    const peerRight = { col: 12, row: 0, colSpan: 8, rowSpan: 10 };
    const next = clampResizeAgainstPeers({
      origin: { col: 0, row: 0 },
      prevSpan: { colSpan: 8, rowSpan: 8 },
      desiredSpan: { colSpan: 16, rowSpan: 14 },
      minSpan: { colSpan: 7, rowSpan: 6 },
      maxSpan: { colSpan: 30, rowSpan: 24 },
      peers: [peerRight],
    });

    // 横向精准卡在 12 列边界（保留 GAP=16px），纵向不受阻挡顺利到达 14 行
    expect(next.colSpan).toBe(12);
    expect(next.rowSpan).toBe(14);
    expect(
      gridBoxesOverlap({ col: 0, row: 0, colSpan: next.colSpan, rowSpan: next.rowSpan }, peerRight),
    ).toBe(false);
  });

  it("向下拉大撞到下方邻居时纵向卡停，同时横向仍可自由拉宽", () => {
    const peerBottom = { col: 0, row: 10, colSpan: 12, rowSpan: 8 };
    const next = clampResizeAgainstPeers({
      origin: { col: 0, row: 0 },
      prevSpan: { colSpan: 8, rowSpan: 8 },
      desiredSpan: { colSpan: 15, rowSpan: 14 },
      minSpan: { colSpan: 7, rowSpan: 6 },
      maxSpan: { colSpan: 30, rowSpan: 24 },
      peers: [peerBottom],
    });

    expect(next.colSpan).toBe(15);
    expect(next.rowSpan).toBe(10);
    expect(
      gridBoxesOverlap({ col: 0, row: 0, colSpan: next.colSpan, rowSpan: next.rowSpan }, peerBottom),
    ).toBe(false);
  });

  it("兼容历史重叠卡片：允许向缩小方向摆脱重叠，禁止继续放大", () => {
    const overlappingPeer = { col: 6, row: 0, colSpan: 8, rowSpan: 8 };
    const shrink = clampResizeAgainstPeers({
      origin: { col: 0, row: 0 },
      prevSpan: { colSpan: 10, rowSpan: 8 },
      desiredSpan: { colSpan: 8, rowSpan: 7 },
      minSpan: { colSpan: 7, rowSpan: 6 },
      maxSpan: { colSpan: 30, rowSpan: 24 },
      peers: [overlappingPeer],
    });
    expect(shrink).toEqual({ colSpan: 8, rowSpan: 7 });

    const grow = clampResizeAgainstPeers({
      origin: { col: 0, row: 0 },
      prevSpan: { colSpan: 10, rowSpan: 8 },
      desiredSpan: { colSpan: 12, rowSpan: 10 },
      minSpan: { colSpan: 7, rowSpan: 6 },
      maxSpan: { colSpan: 30, rowSpan: 24 },
      peers: [overlappingPeer],
    });
    expect(grow).toEqual({ colSpan: 10, rowSpan: 8 });
  });

  it("确保相邻卡间距严格符合 PITCH 栅格契约", () => {
    const frame = computeGridFrame(VP);
    const a = makeGridCard("a", { col: 0, row: 0, colSpan: 10, rowSpan: 8 });
    const b = makeGridCard("b", { col: 10, row: 0, colSpan: 10, rowSpan: 8 });
    const aRight = Math.round(a.desktopLayout.xPct * VP.width) + a.desktopLayout.width;
    const bLeft = Math.round(b.desktopLayout.xPct * VP.width);
    expect(bLeft - aRight).toBe(GAP);
    expect(bLeft - Math.round(a.desktopLayout.xPct * VP.width)).toBe(10 * PITCH);
    expect(frame.originX).toBeGreaterThanOrEqual(24);
  });
});

describe("边界防御与分栏不变量回归", () => {
  it("markSpanOccupied 对超宽邻居严格裁剪边界，绝不发生行回绕污染下一行左侧", () => {
    const cols = 10;
    const rows = 5;
    const occ = new Uint8Array(cols * rows);
    // 故意从 col=8 标记 colSpan=6（超出 cols=10）
    markSpanOccupied(occ, cols, 8, 0, 6, 1, rows);

    // 第 0 行 [8, 10) 被标记，但第 1 行左侧 [0, 4) 必须保持完全空闲
    expect(occ[0 * cols + 8]).toBe(1);
    expect(occ[0 * cols + 9]).toBe(1);
    expect(isSpanFree(occ, cols, 0, 1, 4, 1, rows)).toBe(true);
    // 越界探测必须明确返回 false
    expect(isSpanFree(occ, cols, 8, 0, 4, 1, rows)).toBe(false);
    expect(isSpanFree(occ, cols, -1, 0, 2, 1, rows)).toBe(false);
  });

  it("resolveRightPaneMinCol 在 1440px 与 1707px 分辨率下消除 6 位小数舍入误差，不多缩 1 列", () => {
    for (const vp of [
      { width: 1440, height: 900 },
      { width: 1707, height: 960 },
    ]) {
      const frame = computeGridFrame(vp);
      const orgSpan = 14;
      const org = makeGridCard("org", { col: 0, row: 0, colSpan: orgSpan, rowSpan: frame.rows }, vp);
      // 模拟直接用浮点 xPct * vp.width + width 计算左栏右边界（存在 0.0002~0.0005px 向上舍入）
      const paneLeftPx = org.desktopLayout.xPct * vp.width + org.desktopLayout.width;
      expect(resolveRightPaneMinCol(frame, paneLeftPx)).toBe(orgSpan);
    }
  });

  it("拖动左栏固定卡向右移动时，右栏非固定分页卡绝不被挤入左栏区", () => {
    const frame = computeGridFrame(VP);
    const org = makeGridCard("org", { col: 0, row: 0, colSpan: 12, rowSpan: 10 });
    const paneLeftPx = org.desktopLayout.xPct * VP.width + org.desktopLayout.width;
    const minRightCol = resolveRightPaneMinCol(frame, paneLeftPx);

    const rightCard = makeGridCard("r1", { col: minRightCol, row: 0, colSpan: 10, rowSpan: 8 });

    // 把左栏固定整理卡向右拖到与 r1 重叠的位置（col=10..22）
    const movedOrg = buildGridDesktopRect(org.desktopLayout, frame, {
      page: 0,
      col: 10,
      row: 0,
      colSpan: 12,
      rowSpan: 10,
    });

    const res = resolveDragCollision([org, rightCard], "org", movedOrg, VP, {
      targetPage: 0,
      fixedCardIds: new Set(["org"]),
      paneLeftPx,
      pageWidthPx: VP.width - paneLeftPx,
    });

    expect(res.ok).toBe(true);
    const nextRight = res.cards.find((c) => c.id === "r1")!;
    // 右栏卡片必须位于拖动后整理卡右边界（10+12=22）或其右侧，绝不绕回左侧 col=0
    expect(nextRight.desktopLayout.col).toBeGreaterThanOrEqual(22);
    assertNoOverlapWithGap(res.cards);
  });
});
