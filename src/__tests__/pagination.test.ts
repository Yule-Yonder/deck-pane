// 视口翻页几何纯函数测试：页数计算、整页偏移、骑缝吸附与抽屉分页切片
import { describe, expect, it } from "vitest";
import {
  computeGridFrame,
  GAP,
  migrateCardsToPitchGrid,
  PITCH,
  spanToPx,
} from "../shared/layoutTokens";
import {
  arrangeClassicBentoLayout,
  arrangeCompactPagedLayout,
  arrangeMinimalSymmetricLayout,
  arrangeThemeRecommendedLayout,
  findCrossPageSlot,
  pageLayout,
  paginateItems,
  resolveCardPage,
  resolveThemeClockHidden,
  shiftCardsAfterPageRemoval,
  splitterSnap,
} from "../shared/pagination";
import { resolveThemeAppearance } from "../shared/themeEngine";
import type { CardInstance } from "../shared/types";

describe("pageLayout", () => {
  it("按内容总宽计算页数，至少一页", () => {
    const layout = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 900,
    });
    expect(layout.pageCount).toBe(1);
    const wide = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 3200,
    });
    expect(wide.pageCount).toBe(3);
  });

  it("偏移按页宽整页平移", () => {
    const layout = pageLayout({
      paneLeftPx: 800,
      paneRightPx: 1920,
      pageWidthPx: 1120,
      contentRightPx: 3200,
    });
    expect(layout.offsetFor(0)).toBe(0);
    expect(layout.offsetFor(1)).toBe(-1120);
    expect(layout.offsetFor(5)).toBe(-(layout.pageCount - 1) * 1120);
  });

  it("页宽缺省时回退左右视口宽度，内容右边界不足左栏时仍有一页", () => {
    const layout = pageLayout({
      paneLeftPx: 600,
      paneRightPx: 1600,
      pageWidthPx: 0,
      contentRightPx: 400,
    });
    expect(layout.pageCount).toBe(1);
    expect(layout.offsetFor(-3)).toBe(0);
  });
});

describe("splitterSnap", () => {
  it("落在页缝 ±24px 内时向原所在侧推开，超出容差不动", () => {
    // 页缝在 1120：右侧 10px 内向右推开，左侧 10px 内向左推开
    expect(splitterSnap(1120 + 10, 1120)).toBe(1120 + 25);
    expect(splitterSnap(1120 - 10, 1120)).toBe(1120 - 25);
    expect(splitterSnap(1120 + 40, 1120)).toBe(1120 + 40);
  });

  it("推离后的中心点与页缝距离大于容差，不会半张卡骑缝", () => {
    for (const offset of [-24, -10, -1, 0, 1, 10, 24]) {
      const snapped = splitterSnap(1120 + offset, 1120);
      expect(Math.abs(snapped - 1120)).toBeGreaterThan(24);
    }
  });

  it("页宽非正时原样返回", () => {
    expect(splitterSnap(123, 0)).toBe(123);
  });
});

describe("paginateItems", () => {
  it("按页容量切片并夹取越界页码", () => {
    const items = ["a", "b", "c", "d", "e"];
    expect(paginateItems(items, 0, 2)).toEqual({
      pageCount: 3,
      page: 0,
      items: ["a", "b"],
    });
    expect(paginateItems(items, 9, 2)).toEqual({
      pageCount: 3,
      page: 2,
      items: ["e"],
    });
    expect(paginateItems([], 3, 4)).toEqual({
      pageCount: 1,
      page: 0,
      items: [],
    });
  });
});

describe("findCrossPageSlot", () => {
  it("当前页已满时自动流转到下一页一屏安全区内", () => {
    const res = findCrossPageSlot({
      preferredPage: 0,
      pageWidth: 600,
      pageHeight: 680,
      getOccupied: (p) =>
        p === 0 ? [{ x: 16, y: 16, width: 540, height: 620 }] : [],
      desired: { width: 320, height: 240 },
    });
    expect(res).not.toBeNull();
    expect(res!.page).toBe(1);
    expect(res!.slot.y + res!.slot.height).toBeLessThanOrEqual(680);
  });

  it("所有页都放不下时返回 null", () => {
    const res = findCrossPageSlot({
      preferredPage: 0,
      pageWidth: 600,
      pageHeight: 680,
      getOccupied: () => [{ x: 16, y: 16, width: 540, height: 620 }],
      desired: { width: 320, height: 240 },
      maxPages: 4,
    });
    expect(res).toBeNull();
  });
});

describe("shiftCardsAfterPageRemoval", () => {
  const mkCard = (id: string, page: number, xPct = 0.5): CardInstance => ({
    id,
    kind: "container",
    title: id,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    drawerOrder: 0,
    desktopLayout: { page, xPct, yPct: 0.1, width: 300, height: 220 },
  });

  it("删除中间空白页后自动将后续页卡片页码前移 1 位", () => {
    const cards = [mkCard("c0", 0), mkCard("c2", 2)];
    const shifted = shiftCardsAfterPageRemoval(
      cards,
      1,
      1200,
      400,
      800,
      new Set(),
    );
    expect(shifted).not.toBeNull();
    expect(shifted!.find((c) => c.id === "c0")!.desktopLayout.page).toBe(0);
    expect(shifted!.find((c) => c.id === "c2")!.desktopLayout.page).toBe(1);
  });

  it("删除末尾空白页无需移动卡片时返回 null", () => {
    const cards = [mkCard("c0", 0)];
    expect(
      shiftCardsAfterPageRemoval(cards, 1, 1200, 400, 800, new Set()),
    ).toBeNull();
  });

  it("传入 viewportHeight 时同步刷新当前视口档案 desktopLayoutsByViewport", () => {
    const cards = [mkCard("c0", 0), mkCard("c2", 2)];
    const shifted = shiftCardsAfterPageRemoval(
      cards,
      1,
      1200,
      400,
      800,
      new Set(),
      800,
    );
    expect(shifted).not.toBeNull();
    const moved = shifted!.find((c) => c.id === "c2")!;
    expect(moved.desktopLayout.page).toBe(1);
    expect(moved.desktopLayoutsByViewport?.["1200x800"]?.page).toBe(1);
  });
});

describe("arrangeCompactPagedLayout", () => {
  const mk = (
    id: string,
    layout: Partial<CardInstance["desktopLayout"]>,
    extra?: Partial<CardInstance>,
  ): CardInstance => ({
    id,
    kind: "container",
    title: id,
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    drawerOrder: 0,
    desktopLayout: {
      xPct: 0.5,
      yPct: 0.1,
      width: 320,
      height: 240,
      ...layout,
    },
    ...extra,
  });

  it("归位左侧整理卡并严格保留自定义宽高，右栏卡片零重叠紧凑排布且写入视口档案", () => {
    const organizer = mk(
      "org",
      { page: 0, xPct: 0.3, yPct: 0.2, width: 620, height: 700 },
      { kind: "plugin", pluginTypeId: "desktop-organizer" },
    );
    const cards = [
      organizer,
      mk("a", { page: 0, xPct: 0.5, yPct: 0.1, width: 480, height: 320 }),
      mk("b", { page: 0, xPct: 0.6, yPct: 0.2, width: 260, height: 280 }),
      mk("c", { page: 0, xPct: 0.7, yPct: 0.3, width: 400, height: 220 }),
      mk("d", { page: 0, xPct: 0.8, yPct: 0.4, width: 300, height: 260 }),
    ];
    const res = arrangeCompactPagedLayout(cards, { width: 1920, height: 1080 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(1);

    const frame = computeGridFrame({ width: 1920, height: 1080 });
    const nextOrg = res!.cards.find((c) => c.id === "org")!;
    expect(Math.round(nextOrg.desktopLayout.xPct * 1920)).toBe(frame.originX);
    expect(nextOrg.desktopLayout.canvasY).toBe(frame.originY);
    // 严格保留用户自定义的左侧整理卡宽高
    expect(nextOrg.desktopLayout.width).toBe(620);
    expect(nextOrg.desktopLayout.height).toBe(700);

    // 严格保留每张右栏卡片的自定义宽高、零重叠、底部留出底栏安全区、同步写入视口档案
    const rightCards = res!.cards.filter((c) => c.id !== "org");
    expect(rightCards.find((c) => c.id === "a")!.desktopLayout.width).toBe(480);
    expect(rightCards.find((c) => c.id === "b")!.desktopLayout.width).toBe(260);
    expect(rightCards.find((c) => c.id === "c")!.desktopLayout.width).toBe(400);
    expect(rightCards.find((c) => c.id === "d")!.desktopLayout.width).toBe(300);
    for (const card of rightCards) {
      expect(card.desktopLayout.page).toBe(0);
      expect(card.desktopLayout.xPct * 1920).toBeGreaterThan(
        nextOrg.desktopLayout.xPct * 1920 + nextOrg.desktopLayout.width,
      );
      expect(
        (card.desktopLayout.canvasY ?? 0) + card.desktopLayout.height,
      ).toBeLessThanOrEqual(1080 - 56);
      expect(card.desktopLayoutsByViewport?.["1920x1080"]).toEqual(
        card.desktopLayout,
      );
    }
    // 两两严格不重叠
    for (let i = 0; i < rightCards.length; i += 1) {
      for (let j = i + 1; j < rightCards.length; j += 1) {
        const a = rightCards[i].desktopLayout;
        const b = rightCards[j].desktopLayout;
        const ax = a.xPct * 1920;
        const ay = a.canvasY ?? 0;
        const bx = b.xPct * 1920;
        const by = b.canvasY ?? 0;
        const separated =
          ax + a.width + 12 <= bx ||
          bx + b.width + 12 <= ax ||
          ay + a.height + 12 <= by ||
          by + b.height + 12 <= ay;
        expect(separated).toBe(true);
      }
    }
  });

  it("二维紧凑填洞：高卡旁矮卡下方空位会被下一张卡自动填补，并收紧中间空页", () => {
    const cards = [
      // 高卡在左，矮卡在右，第 3 张应自动塞进矮卡下方空洞（y = 20 + 200 + 14 = 234）而非另起一行
      mk("tall", { page: 0, xPct: 0.02, yPct: 0.02, width: 320, height: 420 }),
      mk("short", { page: 0, xPct: 0.4, yPct: 0.02, width: 320, height: 200 }),
      mk("fill", { page: 0, xPct: 0.7, yPct: 0.02, width: 320, height: 200 }),
      // 孤立在第 2 页的卡片（第 1 页为空）应被收紧到第 1 页
      mk("far", { page: 2, xPct: 0.1, yPct: 0.1, width: 320, height: 220 }),
    ];
    const res = arrangeCompactPagedLayout(cards, { width: 900, height: 800 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(2);
    const frame = computeGridFrame({ width: 900, height: 800 });
    const fill = res!.cards.find((c) => c.id === "fill")!.desktopLayout;
    const short = res!.cards.find((c) => c.id === "short")!.desktopLayout;
    expect(fill.page).toBe(0);
    expect(fill.canvasY).toBe(frame.originY + (short.rowSpan ?? 7) * PITCH);
    expect(res!.cards.find((c) => c.id === "far")!.desktopLayout.page).toBe(1);
  });

  it("保留多页卡片既有分组，且单页超载时自动溢出到下一页不重叠", () => {
    const cards = Array.from({ length: 7 }, (_, i) =>
      mk(`c${i}`, { page: 0, xPct: 0.1, yPct: 0.1, width: 300, height: 200 }),
    );
    // 1024x500 无整理卡时可用宽 984、可用高 424：每页最多 3 列 x 2 行 = 6 张，第 7 张自动流转到第 2 页
    const res = arrangeCompactPagedLayout(cards, { width: 1024, height: 500 });
    expect(res).not.toBeNull();
    expect(res!.pageCount).toBe(2);
    expect(res!.cards.filter((c) => c.desktopLayout.page === 1)).toHaveLength(1);
  });

  it("卡片总数超过 4 页最大容量时返回 null，避免挤出无滚动条视口", () => {
    const cards = Array.from({ length: 25 }, (_, i) =>
      mk(`c${i}`, { page: 0, xPct: 0.1, yPct: 0.1, width: 300, height: 200 }),
    );
    expect(arrangeCompactPagedLayout(cards, { width: 1024, height: 500 })).toBeNull();
  });

  it("开放给主题的 perimeter-spine 策略优先将新卡放在右侧视觉脊线下方而非侵占屏幕中央", () => {
    const frame = computeGridFrame({ width: 1920, height: 1000 });
    const res = findCrossPageSlot({
      preferredPage: 0,
      pageWidth: 1920,
      pageHeight: 1000,
      getOccupied: () => [
        { x: frame.originX, y: frame.originY, width: 432, height: 400 },
        { x: frame.originX + (frame.cols - 12) * PITCH, y: frame.originY, width: 368, height: 208 },
      ],
      desired: { width: 368, height: 176 },
      placement: { strategy: "perimeter-spine", spineWidth: 368 },
    });
    expect(res).not.toBeNull();
    expect(res!.page).toBe(0);
    expect(res!.slot.x).toBe(frame.originX + (frame.cols - 12) * PITCH);
    expect(res!.slot.y).toBe(frame.originY + 7 * PITCH);
  });

  it("arrangeClassicBentoLayout 隐藏雪镜时钟并把紧凑贴纸恢复为经典两栏尺寸", () => {
    const cards = [
      mk("org", { xPct: 0.02, yPct: 0.02, width: 440, height: 408 }, { kind: "plugin", pluginTypeId: "desktop-organizer" }),
      mk("clk", { xPct: 0.78, yPct: 0.02, width: 164, height: 164 }, { kind: "plugin", pluginTypeId: "desktop-clock" }),
      mk("cmd", { xPct: 0.78, yPct: 0.25, width: 396, height: 56 }, { kind: "plugin", pluginTypeId: "quick-commands" }),
    ];
    const out = arrangeClassicBentoLayout(cards, { width: 1920, height: 1080 });
    expect(out).not.toBeNull();
    expect(out!.cards.find((c) => c.id === "clk")?.hidden).toBe(true);
    expect(out!.cards.find((c) => c.id === "cmd")?.desktopLayout.height).toBe(272);
    expect(out!.cards.find((c) => c.id === "org")?.desktopLayout.width).toBeGreaterThanOrEqual(448);
  });

  it("经典 Bento 整理卡恢复约 46% 宽，并忽略经典主题不支持的 compact 残留", () => {
    const vp = { width: 2434, height: 1475 };
    const appearance = resolveThemeAppearance({
      id: "classic-b",
      name: "风格 B · 经典",
      tokens: {},
      css: "",
    });
    const cards = [
      mk("org", { xPct: 0.02, yPct: 0.02, width: 624, height: 1040 }, { kind: "plugin", pluginTypeId: "desktop-organizer" }),
      mk("mail", { xPct: 0.6, yPct: 0.05, width: 368, height: 48 }, { kind: "plugin", pluginTypeId: "mail", appearanceVariant: "compact" }),
      mk("todo", { xPct: 0.6, yPct: 0.2, width: 368, height: 208 }, { kind: "plugin", pluginTypeId: "todo-list" }),
      mk("cmd", { xPct: 0.8, yPct: 0.2, width: 368, height: 272 }, { kind: "plugin", pluginTypeId: "quick-commands" }),
      mk("notes", { xPct: 0.8, yPct: 0.5, width: 304, height: 240 }, { kind: "notes" }),
    ];
    const out = arrangeClassicBentoLayout(cards, vp, undefined, appearance);
    expect(out).not.toBeNull();
    const org = out!.cards.find((c) => c.id === "org")!;
    expect(org.desktopLayout.width / vp.width).toBeGreaterThanOrEqual(0.42);
    expect(org.desktopLayout.width / vp.width).toBeLessThanOrEqual(0.48);
    const mail = out!.cards.find((c) => c.id === "mail")!;
    expect(mail.desktopLayout.width).toBeGreaterThanOrEqual(336);
    expect(mail.desktopLayout.height).toBe(336);
    // 右侧卡不会在宽屏被压成 4 列：最多 3 个不同列起点
    const rightX = new Set(
      out!.cards
        .filter((c) => c.id !== "org")
        .map((c) => Math.round(c.desktopLayout.xPct * vp.width)),
    );
    expect(rightX.size).toBeGreaterThanOrEqual(2);
    expect(rightX.size).toBeLessThanOrEqual(3);
  });

  describe("节距栅格布局不变量（尺寸守恒 / 恒定 16px 间距 / 对称边距 / 整数像素 / 幂等）", () => {
    it("1. 尺寸守恒 + 2. 等距 16px + 3. 对称边距 + 4. 整数节距对齐 + 5. 幂等性", () => {
      const vp = { width: 1920, height: 1080 };
      const frame = computeGridFrame(vp);
      const rawCards = [
        mk("org", { page: 0, xPct: 0.2, yPct: 0.1, width: spanToPx(16), height: spanToPx(20) }, { kind: "plugin", pluginTypeId: "desktop-organizer" }),
        mk("c1", { page: 0, xPct: 0.5, yPct: 0.05, width: spanToPx(10), height: spanToPx(8) }),
        mk("c2", { page: 0, xPct: 0.7, yPct: 0.15, width: spanToPx(10), height: spanToPx(10) }),
        mk("c3", { page: 0, xPct: 0.5, yPct: 0.4, width: spanToPx(10), height: spanToPx(8) }),
        mk("c4", { page: 0, xPct: 0.7, yPct: 0.5, width: spanToPx(10), height: spanToPx(6) }),
      ];
      const { cards: migrated } = migrateCardsToPitchGrid(rawCards);
      const beforeSizes = new Map(migrated.map((c) => [c.id, { w: c.desktopLayout.width, h: c.desktopLayout.height }]));

      const first = arrangeCompactPagedLayout(migrated, vp);
      expect(first).not.toBeNull();
      expect(first!.clampedIds).toEqual([]);

      // 1. 尺寸守恒：整理前后每张可见卡 width/height 完全相等
      for (const card of first!.cards) {
        expect(card.desktopLayout.width).toBe(beforeSizes.get(card.id)!.w);
        expect(card.desktopLayout.height).toBe(beforeSizes.get(card.id)!.h);
        // 4. 整数与节距对齐
        const x = Math.round(card.desktopLayout.xPct * vp.width);
        const y = card.desktopLayout.canvasY!;
        expect(Number.isInteger(x)).toBe(true);
        expect(Number.isInteger(y)).toBe(true);
        expect((x - frame.originX) % PITCH).toBe(0);
        expect((y - frame.originY) % PITCH).toBe(0);
        expect((card.desktopLayout.width + GAP) % PITCH).toBe(0);
        expect((card.desktopLayout.height + GAP) % PITCH).toBe(0);
      }

      // 2. 等距：任意两张水平/垂直直接相邻的卡片间隔严格等于 GAP (16px)
      const placed = first!.cards.map((c) => ({
        x: Math.round(c.desktopLayout.xPct * vp.width),
        y: c.desktopLayout.canvasY!,
        w: c.desktopLayout.width,
        h: c.desktopLayout.height,
      }));
      let checkedAdjacency = 0;
      for (let i = 0; i < placed.length; i += 1) {
        for (let j = i + 1; j < placed.length; j += 1) {
          const a = placed[i];
          const b = placed[j];
          const yOverlap = a.y < b.y + b.h && b.y < a.y + a.h;
          const xOverlap = a.x < b.x + b.w && b.x < a.x + a.w;
          if (yOverlap) {
            const dx = a.x < b.x ? b.x - (a.x + a.w) : a.x - (b.x + b.w);
            expect(dx).toBeGreaterThanOrEqual(GAP);
            if (dx < PITCH) {
              expect(dx).toBe(GAP);
              checkedAdjacency += 1;
            }
          }
          if (xOverlap) {
            const dy = a.y < b.y ? b.y - (a.y + a.h) : a.y - (b.y + b.h);
            expect(dy).toBeGreaterThanOrEqual(GAP);
            if (dy < PITCH) {
              expect(dy).toBe(GAP);
              checkedAdjacency += 1;
            }
          }
        }
      }
      expect(checkedAdjacency).toBeGreaterThan(0);

      // 3. 对称边距：gridFrame 的左右/上下留白误差 <= 1px
      const leftMargin = frame.originX;
      const rightMargin = vp.width - (frame.originX + frame.contentWidth);
      const topMargin = frame.originY;
      const bottomMargin = vp.height - (frame.originY + frame.contentHeight);
      expect(Math.abs(leftMargin - rightMargin)).toBeLessThanOrEqual(1);
      expect(Math.abs(topMargin - bottomMargin)).toBeLessThanOrEqual(1);

      // 5. 幂等：连续整理两次，结果完全一致
      const second = arrangeCompactPagedLayout(first!.cards, vp);
      expect(second).not.toBeNull();
      expect(second!.cards.map((c) => c.desktopLayout)).toEqual(
        first!.cards.map((c) => c.desktopLayout),
      );
    });
  });

  describe("arrangeMinimalSymmetricLayout 与边界回归", () => {
    it("纯整理卡桌面时整理卡左移更新不会丢失，且停留在 col=0", () => {
      const vp = { width: 1440, height: 900 };
      const frame = computeGridFrame(vp, { top: 116, bottom: 76 });
      const cards = [
        mk(
          "org",
          { page: 0, xPct: 0.65, yPct: 0.2, width: spanToPx(14), height: spanToPx(13) },
          { kind: "plugin", pluginTypeId: "desktop-organizer" },
        ),
      ];
      const res = arrangeMinimalSymmetricLayout(cards, vp);
      expect(res).not.toBeNull();
      const nextOrg = res!.cards.find((c) => c.id === "org")!;
      expect(nextOrg.desktopLayout.col).toBe(0);
      expect(Math.round(nextOrg.desktopLayout.xPct * vp.width)).toBe(frame.originX);
    });

    it("跨页溢出时基于真实占用矩阵寻位，绝不叠压 page 1 已有卡片，且保留 standard 卡片自身宽度", () => {
      const vp = { width: 1440, height: 820 };
      const insets = { top: 116, bottom: 76 };
      const frame = computeGridFrame(vp, insets);
      const wideStdWidth = spanToPx(16); // 496px > RIGHT_SPINE_SPAN (12 列 = 368px)

      const cards: CardInstance[] = [
        mk(
          "org",
          { page: 0, xPct: 0.05, yPct: 0.15, width: spanToPx(14), height: spanToPx(13) },
          { kind: "plugin", pluginTypeId: "desktop-organizer" },
        ),
        mk(
          "clk",
          { page: 0, xPct: 0.7, yPct: 0.15, width: spanToPx(6), height: spanToPx(6) },
          { kind: "plugin", pluginTypeId: "desktop-clock" },
        ),
        mk(
          "vault",
          { page: 0, xPct: 0.82, yPct: 0.15, width: spanToPx(6), height: spanToPx(6) },
          { kind: "plugin", pluginTypeId: "vault" },
        ),
        // 多张 page 0 卡片迫使部分卡片溢出到 page 1，其中含 standard 宽卡
        mk(
          "std-wide",
          {
            page: 0,
            xPct: 0.5,
            yPct: 0.2,
            width: wideStdWidth,
            height: spanToPx(7),
            colSpan: 16,
            rowSpan: 7,
          },
          { appearanceVariant: "standard" },
        ),
        mk(
          "todo-1",
          { page: 0, xPct: 0.7, yPct: 0.3, width: spanToPx(12), height: spanToPx(7) },
          { kind: "plugin", pluginTypeId: "todo-list" },
        ),
        mk(
          "todo-2",
          { page: 0, xPct: 0.7, yPct: 0.5, width: spanToPx(12), height: spanToPx(7) },
          { kind: "plugin", pluginTypeId: "todo-list" },
        ),
        mk(
          "todo-3",
          { page: 0, xPct: 0.7, yPct: 0.7, width: spanToPx(12), height: spanToPx(7) },
          { kind: "plugin", pluginTypeId: "todo-list" },
        ),
        // page 1 原本已有一张右脊线顶部卡片
        mk(
          "p1-existing",
          { page: 1, xPct: 0.7, yPct: 0.15, width: spanToPx(12), height: spanToPx(7) },
          { kind: "plugin", pluginTypeId: "todo-list" },
        ),
      ];

      const res = arrangeMinimalSymmetricLayout(cards, vp, insets);
      expect(res).not.toBeNull();
      expect(res!.pageCount).toBeGreaterThanOrEqual(2);

      // standard 外观卡片必须保留 16 列原宽，不被强行压回 12 列
      const stdCard = res!.cards.find((c) => c.id === "std-wide")!;
      expect(stdCard.desktopLayout.colSpan).toBe(16);
      expect(stdCard.desktopLayout.width).toBe(wideStdWidth);

      // 所有页内任意两张可见卡片严格不重叠，且所有卡片底边不越出安全视口
      const visible = res!.cards.filter((c) => !c.hidden);
      for (const card of visible) {
        const y = card.desktopLayout.canvasY ?? Math.round(card.desktopLayout.yPct * vp.height);
        expect(y + card.desktopLayout.height).toBeLessThanOrEqual(frame.originY + frame.contentHeight);
      }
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
    });

    it("纯整理卡占满可用宽度时 arrangeCompactPagedLayout 不再误判失败，且 resolveCardPage 防御非有限脏值", () => {
      const vp = { width: 1024, height: 768 };
      const frame = computeGridFrame(vp);
      const fullWidthOrg = mk(
        "org-full",
        {
          page: Number.NaN,
          xPct: 0.1,
          yPct: 0.1,
          width: spanToPx(frame.cols),
          height: spanToPx(12),
          colSpan: frame.cols,
          rowSpan: 12,
        },
        { kind: "plugin", pluginTypeId: "desktop-organizer" },
      );

      expect(resolveCardPage(fullWidthOrg, vp.width, 0, vp.width)).toBe(0);
      const res = arrangeCompactPagedLayout([fullWidthOrg], vp);
      expect(res).not.toBeNull();
      expect(res!.cards[0].desktopLayout.col).toBe(0);
    });
  });

  describe("主题扩展契约（spineWidth / cardPresets.defaultSize / desktop-clock 显隐）", () => {
    it("自定义 layoutPreset + perimeter-spine 遵循 spineWidth 与 cardPresets.defaultSize，且不强制隐藏或拉伸第三方卡片", () => {
      const vp = { width: 1600, height: 900 };
      const customAppearance = resolveThemeAppearance({
        id: "third-party-spine",
        name: "Third Party Spine",
        tokens: { "--td-text-primary": "#0f172a" },
        css: "",
        layoutPreset: { kind: "custom-ring" },
        workspace: { splitMode: "none" },
        placement: { strategy: "perimeter-spine", spineWidth: 432 }, // 14 列
        cardPresets: {
          "custom-widget": {
            variant: "compact",
            defaultSize: { width: 208, height: 144 }, // 7×5
          },
        },
      });
      const cards: CardInstance[] = [
        mk("clk", { xPct: 0.7, yPct: 0.1, width: 176, height: 176 }, { kind: "plugin", pluginTypeId: "desktop-clock", hidden: true }),
        mk("todo", { xPct: 0.7, yPct: 0.3, width: 304, height: 304 }, { kind: "plugin", pluginTypeId: "todo-list" }),
        mk("cw", { xPct: 0.7, yPct: 0.6, width: 304, height: 240 }, { kind: "plugin", pluginTypeId: "custom-widget" }),
      ];
      const res = arrangeThemeRecommendedLayout(cards, vp, undefined, customAppearance);
      expect(res).not.toBeNull();
      const outClk = res!.cards.find((c) => c.id === "clk")!;
      const outTodo = res!.cards.find((c) => c.id === "todo")!;
      const outCw = res!.cards.find((c) => c.id === "cw")!;
      expect(outClk.hidden).toBe(false);
      // 脊线宽度遵循 432px (14 列)，不再写死 368px
      expect(outTodo.desktopLayout.width).toBe(432);
      // 第三方插件卡片保留 cardPresets.defaultSize (208×144)
      expect(outCw.desktopLayout.width).toBe(208);
      expect(outCw.desktopLayout.height).toBe(144);
    });

    it("经典流式主题若通过 cardPresets['desktop-clock'].hidden=false 显式启用时钟，不被强制隐藏", () => {
      const vp = { width: 1600, height: 900 };
      const customBento = resolveThemeAppearance({
        id: "bento-with-clock",
        name: "Bento With Clock",
        tokens: { "--td-text-primary": "#0f172a" },
        css: "",
        layoutPreset: { kind: "classic-bento" },
        workspace: { splitMode: "organizer-left" },
        placement: { strategy: "flow-top-left" },
        cardPresets: {
          "desktop-clock": {
            hidden: false,
            defaultSize: { width: 176, height: 176 },
          },
        },
      });
      const cards: CardInstance[] = [
        mk("clk", { xPct: 0.5, yPct: 0.1, width: 176, height: 176 }, { kind: "plugin", pluginTypeId: "desktop-clock", hidden: true }),
        mk("todo", { xPct: 0.5, yPct: 0.4, width: 304, height: 304 }, { kind: "plugin", pluginTypeId: "todo-list" }),
      ];
      const out = arrangeThemeRecommendedLayout(cards, vp, undefined, customBento);
      expect(out).not.toBeNull();
      const outClk = out!.cards.find((c) => c.id === "clk")!;
      expect(outClk.hidden).toBe(false);
      expect(outClk.desktopLayout.width).toBe(176);
      expect(outClk.desktopLayout.height).toBe(176);

      // 未配置 desktop-clock 的第三方自定义布局主题：保留卡片当前 hidden 原状，不强制隐藏
      const neutralCustom = resolveThemeAppearance({
        id: "neutral-custom",
        name: "Neutral",
        tokens: { "--td-text-primary": "#0f172a" },
        css: "",
        layoutPreset: { kind: "masonry-custom" },
      });
      expect(resolveThemeClockHidden(false, neutralCustom)).toBe(false);
      expect(resolveThemeClockHidden(true, neutralCustom)).toBe(true);
    });
  });
});
