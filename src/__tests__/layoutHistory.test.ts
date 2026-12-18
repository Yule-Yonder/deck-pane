// 桌面布局历史记录引擎单元测试：防频繁合并、微小抖动过滤、去重、收藏与纯几何恢复
import { describe, expect, it } from "vitest";
import {
  LAYOUT_HISTORY_LAYOUT_VERSION,
  MANUAL_MERGE_WINDOW_MS,
  MAX_LAYOUT_HISTORY,
  appendLayoutHistorySnapshot,
  createLayoutSnapshotEntry,
  findLatestSnapshotForThemeViewport,
  isLayoutMeaningfullyDifferent,
  restoreCardsFromLayoutSnapshot,
} from "../shared/layoutHistory";
import type { CardInstance, LayoutHistoryEntry } from "../shared/types";

const VP = { width: 1920, height: 1080 };

function makeCard(
  id: string,
  xPct: number,
  yPct: number,
  width = 320,
  height = 280,
  title = id,
): CardInstance {
  return {
    id,
    kind: "container",
    title,
    items: [
      {
        id: `item-${id}`,
        type: "url",
        title: `保留数据-${id}`,
        url: "https://example.com",
        createdAt: "2026-12-03T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
      },
    ],
    hidden: false,
    collapsed: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct, yPct, width, height },
    drawerOrder: 0,
  };
}

describe("layoutHistory", () => {
  it("保存分区、图标顺序、折叠与壁纸，恢复时保留当前文件和系统图标设置", () => {
    const wallpaper = { id: "a".repeat(64), opacity: 0 };
    const area = { id: "dev", name: "开发", x: 25, y: 16, width: 200, height: 160, paths: ["b", "a"], wallpaper };
    const organizerLayout = { areas: [area], loose: ["c"], looseCollapsed: true, sizes: { b: "large" } };
    const card = {
      ...makeCard("desk", 0.1, 0.1), pluginTypeId: "desktop-organizer",
      pluginConfig: {
        organizerLayout, organizerMode: "orbit", tileView: "grid", hideSystemIcons: true,
        orbitStyle: "fan", orbitBackground: { id: "stars", opacity: 73 },
      },
    };
    const entry = createLayoutSnapshotEntry([card], "manual_save", VP);
    expect(entry.cards[0].organizer).not.toHaveProperty("hideSystemIcons");
    area.paths.reverse();
    wallpaper.opacity = 82;
    card.pluginConfig.orbitBackground.id = "meadow";
    card.pluginConfig.orbitStyle = "gallery";
    card.pluginConfig.hideSystemIcons = false;
    const { nextCards } = restoreCardsFromLayoutSnapshot([card], entry);
    expect(nextCards[0].pluginConfig).toMatchObject({
      hideSystemIcons: false, organizerMode: "orbit", tileView: "grid",
      orbitStyle: "fan", orbitBackground: { id: "stars", opacity: 73 },
      organizerLayout: {
        looseCollapsed: true, loose: ["c"], sizes: { b: "large" },
        areas: [{ ...area, paths: ["b", "a"], wallpaper: { ...wallpaper, opacity: 0 } }],
      },
    });
    expect(nextCards[0].items).toBe(card.items);
    const backup = appendLayoutHistorySnapshot({
      history: [entry], beforeCards: [card], afterCards: nextCards, reason: "before_restore", viewport: VP,
    });
    expect(backup.recorded).toBe(true);
    delete entry.cards[0].organizer;
    expect(restoreCardsFromLayoutSnapshot([card], entry).nextCards[0].pluginConfig).toEqual(card.pluginConfig);
  });

  it("主题切换快照恢复只接受修复后的布局版本，旧版坏快照不会自动还原", () => {
    const current = createLayoutSnapshotEntry([makeCard("a", 0.1, 0.1)], "manual_save", VP, 1000, {
      id: "classic-b",
      name: "经典 B",
    });
    expect(current.layoutVersion).toBe(LAYOUT_HISTORY_LAYOUT_VERSION);
    const legacy: LayoutHistoryEntry = {
      ...createLayoutSnapshotEntry([makeCard("a", 0.1, 0.1)], "manual_save", VP, 2000, {
        id: "classic-b",
        name: "经典 B",
      }),
      id: "legacy",
    };
    delete legacy.layoutVersion;
    // 新版快照在前，旧版快照即使更晚也不能被自动恢复选中
    const hit = findLatestSnapshotForThemeViewport([legacy, current], "classic-b", VP);
    expect(hit?.id).toBe(current.id);
    expect(findLatestSnapshotForThemeViewport([legacy], "classic-b", VP)).toBeNull();
  });

  it("只改 3D 背景也会记录，导入时拒绝任意资源地址和非法样式", () => {
    const card = { ...makeCard("scene", 0, 0), pluginTypeId: "desktop-organizer", pluginConfig: { organizerMode: "orbit" } };
    const withScene = (id: string) => ({
      ...card, pluginConfig: { ...card.pluginConfig, orbitStyle: "invalid", orbitBackground: { id, opacity: 160 } },
    });
    expect(isLayoutMeaningfullyDifferent([card], [withScene("ocean")], VP)).toBe(true);
    const detail = (id: string) => createLayoutSnapshotEntry([withScene(id)], "manual_save", VP).cards[0].organizer;
    expect(detail("https://example.org/image")?.orbitBackground).toBeUndefined();
    expect(detail("__proto__")?.orbitBackground).toBeUndefined();
    expect(detail("ocean")?.orbitStyle).toBe("ring");
    expect(detail("a".repeat(64))?.orbitBackground?.opacity).toBe(100);
  });

  it("跨页移动或画布纵坐标移动会记录为布局变化", () => {
    const before = makeCard("c1", 0.1, 0.1);
    before.desktopLayout = { ...before.desktopLayout, page: 0, canvasY: 100 };
    const movedPage = { ...before, desktopLayout: { ...before.desktopLayout, page: 1 } };
    const movedY = { ...before, desktopLayout: { ...before.desktopLayout, canvasY: 150 } };
    expect(isLayoutMeaningfullyDifferent([before], [movedPage], VP)).toBe(true);
    expect(isLayoutMeaningfullyDifferent([before], [movedY], VP)).toBe(true);
  });

  it("快照保存显式页码并能还原旧分页坐标", () => {
    const current = makeCard("c1", 0.6, 0.1);
    current.desktopLayout = { ...current.desktopLayout, page: 2, canvasY: 108 };
    const snapshot = createLayoutSnapshotEntry([current], "manual_save", { width: 1000, height: 700 });
    expect(snapshot.pageCount).toBeGreaterThanOrEqual(3);
    const legacy = { ...snapshot, viewport: { width: 1000, height: 700 }, paneLeftPct: 0.4, cards: [{ ...snapshot.cards[0], desktopLayout: { xPct: 1.2, yPct: 0.1, width: 320, height: 280 } }] };
    expect(restoreCardsFromLayoutSnapshot([current], legacy).nextCards[0].desktopLayout.page).toBe(1);
  });
  it("忽略不足 8px 的微小抖动，并在合并窗口内合并连续手动拖拽而不刷屏", () => {
    const startCards = [makeCard("c1", 0.1, 0.1)];
    const microNudge = [makeCard("c1", 0.101, 0.101)];

    // 微小抖动不记录
    const r0 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: startCards,
      afterCards: microNudge,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 1000,
    });
    expect(r0.recorded).toBe(false);
    expect(r0.history).toHaveLength(0);

    // 第 1 次有效拖动 -> 保留拖动前布局
    const moved1 = [makeCard("c1", 0.2, 0.1)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: startCards,
      afterCards: moved1,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000,
    });
    expect(r1.recorded).toBe(true);
    expect(r1.history).toHaveLength(1);
    expect(r1.history[0].cards[0].desktopLayout.xPct).toBe(0.1);

    // 合并窗口内第 2 次拖动 -> 不新增碎片记录，仅更新时间窗
    const moved2 = [makeCard("c1", 0.35, 0.25)];
    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: moved1,
      afterCards: moved2,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000 + 2500,
      lastManualSessionAtMs: r1.nextManualSessionAtMs,
    });
    expect(r2.recorded).toBe(false);
    expect(r2.history).toHaveLength(1);
    expect(r2.history[0].cards[0].desktopLayout.xPct).toBe(0.1);

    // 超过合并窗口后的新一次拖动 -> 产生新的记录
    const moved3 = [makeCard("c1", 0.5, 0.4)];
    const r3 = appendLayoutHistorySnapshot({
      history: r2.history,
      beforeCards: moved2,
      afterCards: moved3,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000 + 2500 + MANUAL_MERGE_WINDOW_MS + 500,
      lastManualSessionAtMs: r2.nextManualSessionAtMs,
    });
    expect(r3.recorded).toBe(true);
    expect(r3.history).toHaveLength(2);
    expect(r3.history[0].cards[0].desktopLayout.xPct).toBe(0.35);
  });

  it("一键重排紧凑布局绕过手拖合并窗口且与栈顶完全相同时自动去重", () => {
    const cInit = [makeCard("c1", 0.08, 0.12)];
    const cMoved = [makeCard("c1", 0.24, 0.18)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: cInit,
      afterCards: cMoved,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 1000,
    });
    expect(r1.history).toHaveLength(1);

    const cCompact = [makeCard("c1", 0.5, 0.02)];
    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: cMoved,
      afterCards: cCompact,
      reason: "compact_bento",
      viewport: VP,
      nowMs: 2500,
      lastManualSessionAtMs: r1.nextManualSessionAtMs,
    });
    expect(r2.recorded).toBe(true);
    expect(r2.history).toHaveLength(2);
    expect(r2.history[0].label).toBe("重置布局前");

    // 若再次传入与栈顶完全相同的布局快照，自动去重
    const rDup = appendLayoutHistorySnapshot({
      history: r2.history,
      beforeCards: cMoved,
      afterCards: cCompact,
      reason: "compact_bento",
      viewport: VP,
      nowMs: 4000,
    });
    expect(rDup.recorded).toBe(false);
    expect(rDup.history).toHaveLength(2);
  });

  it("超过 20 条上限时优先保留收藏记录并裁剪最旧的未收藏记录", () => {
    let history: LayoutHistoryEntry[] = [
      {
        ...createLayoutSnapshotEntry(
          [makeCard("pinned", 0.05, 0.05)],
          "manual_save",
          VP,
          100,
        ),
        pinned: true,
      },
    ];
    for (let i = 1; i <= MAX_LAYOUT_HISTORY + 5; i += 1) {
      const before = [makeCard("c1", (i % 10) * 0.05, 0.1)];
      const after = [makeCard("c1", ((i + 1) % 10) * 0.05, 0.3)];
      history = appendLayoutHistorySnapshot({
        history,
        beforeCards: before,
        afterCards: after,
        reason: "compact_bento",
        viewport: VP,
        nowMs: 1000 + i * 10000,
      }).history;
    }

    expect(history).toHaveLength(MAX_LAYOUT_HISTORY);
    expect(history.some((e) => e.pinned)).toBe(true);
  });

  it("恢复布局时只还原几何坐标与显隐折叠状态，绝不回滚卡片内部业务数据", () => {
    const oldCardA = makeCard("c1", 0.02, 0.03, 880, 960, "桌面快捷整理");
    const deletedOld = makeCard("deleted-1", 0.6, 0.2, 320, 280);
    const snapshot = createLayoutSnapshotEntry(
      [oldCardA, deletedOld],
      "compact_bento",
      VP,
      1000,
    );

    const modifiedCardA: CardInstance = {
      ...oldCardA,
      desktopLayout: { xPct: 0.55, yPct: 0.4, width: 420, height: 320 },
      collapsed: true,
      items: [
        {
          id: "new-item-must-keep",
          type: "url",
          title: "恢复布局后仍必须保留的新条目",
          url: "https://keep.example.com",
          createdAt: "2026-12-03T12:00:00.000Z",
          updatedAt: "2026-12-03T12:00:00.000Z",
        },
      ],
    };
    // 快照之后新建的卡片放在 (0.02, 0.03) 与恢复出来的 c1 重叠
    const postNewCard = makeCard("new-after", 0.02, 0.03, 320, 280);

    const { nextCards, restoredCount, skippedDeletedCount } =
      restoreCardsFromLayoutSnapshot([modifiedCardA, postNewCard], snapshot);

    expect(restoredCount).toBe(1);
    expect(skippedDeletedCount).toBe(1);
    const restoredA = nextCards.find((c) => c.id === "c1")!;
    expect(restoredA.desktopLayout).toEqual(oldCardA.desktopLayout);
    expect(restoredA.collapsed).toBe(false);
    // 业务条目保留不回滚
    expect(restoredA.items[0].title).toBe("恢复布局后仍必须保留的新条目");

    // 快照之后新建卡片被自动避让出 c1 区域
    const keptNew = nextCards.find((c) => c.id === "new-after")!;
    expect(keptNew.desktopLayout.xPct).toBeGreaterThan(0.4);
  });

  it("切换主题备份快照会携带来源 themeId 与 themeName（仅保留手工历史，不自动套用）", () => {
    const cD = [makeCard("c1", 0.72, 0.1, 168, 148)];
    const cA = [makeCard("c1", 0.52, 0.1, 320, 280)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: cD,
      afterCards: cA,
      reason: "theme_switch",
      viewport: { width: 2048, height: 1241 },
      theme: { id: "minimal-frameless", name: "风格 D · 极简无框雪镜" },
      nowMs: 1000,
    });
    expect(r1.recorded).toBe(true);
    expect(r1.entry?.themeId).toBe("minimal-frameless");
    expect(r1.entry?.themeName).toBe("风格 D · 极简无框雪镜");

    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: cA,
      afterCards: cD,
      reason: "theme_switch",
      viewport: { width: 1920, height: 1080 },
      theme: { id: "adaptive-clear", name: "风格 B · 自适应通透玻璃" },
      nowMs: 2000,
    });
    expect(r2.recorded).toBe(true);
    expect(r2.history).toHaveLength(2);
    expect(r2.history[0].themeId).toBe("adaptive-clear");
    expect(r2.history[1].themeId).toBe("minimal-frameless");
  });

  it("机械卡栈主题快照记录左托架/右侧队列/焦点，并标记布局 ID", () => {
    const previousLayout = window.localStorage.getItem("td_mechanical_reel_layout_v1");
    const previousFocus = window.localStorage.getItem("td_mechanical_reel_focus");
    const previousVariant = window.localStorage.getItem("td_mechanical_reel_variant");
    try {
      window.localStorage.setItem(
        "td_mechanical_reel_layout_v1",
        JSON.stringify({ tray: ["a", "hidden-x"], queue: ["b", "c"] }),
      );
      window.localStorage.setItem("td_mechanical_reel_focus", "b");
      window.localStorage.setItem("td_mechanical_reel_variant", "cardstack");
      const cards = [
        makeCard("a", 0.1, 0.1),
        makeCard("b", 0.2, 0.1),
        makeCard("c", 0.3, 0.1),
        { ...makeCard("hidden-x", 0.4, 0.1), hidden: true },
      ];
      const entry = createLayoutSnapshotEntry(
        cards,
        "manual_save",
        VP,
        1000,
        { id: "mechanical-reel", name: "机械卡栈", layoutId: "builtin.mechanical-reel" },
      );
      expect(entry.themeId).toBe("mechanical-reel");
      expect(entry.themeLayoutId).toBe("builtin.mechanical-reel");
      expect(entry.mechanicalReel).toEqual({
        variant: "cardstack",
        trayIds: ["a"],
        queueIds: ["b", "c"],
        focusId: "b",
      });
    } finally {
      if (previousLayout === null) window.localStorage.removeItem("td_mechanical_reel_layout_v1");
      else window.localStorage.setItem("td_mechanical_reel_layout_v1", previousLayout);
      if (previousFocus === null) window.localStorage.removeItem("td_mechanical_reel_focus");
      else window.localStorage.setItem("td_mechanical_reel_focus", previousFocus);
      if (previousVariant === null) window.localStorage.removeItem("td_mechanical_reel_variant");
      else window.localStorage.setItem("td_mechanical_reel_variant", previousVariant);
    }
  });

  it("位移不超过 2 格、缩放不超过 1 格且不挤动他卡时不写快照", () => {
    const base = [makeCard("c1", 0.1, 0.1, 320, 280)];
    // 位移 2 格 = 64px
    const moved2 = [makeCard("c1", 0.1 + 64 / 1920, 0.1 + 64 / 1080, 320, 280)];
    const rMove2 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: base,
      afterCards: moved2,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 1000,
    });
    expect(rMove2.recorded).toBe(false);

    // 缩放 1 格 = 32px
    const resized1 = [makeCard("c1", 0.1, 0.1, 352, 280)];
    const rResize1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: base,
      afterCards: resized1,
      reason: "manual_resize",
      viewport: VP,
      nowMs: 2000,
    });
    expect(rResize1.recorded).toBe(false);

    // 位移 3 格 = 96px -> 需要备份
    const moved3 = [makeCard("c1", 0.1 + 96 / 1920, 0.1, 320, 280)];
    const rMove3 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: base,
      afterCards: moved3,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 3000,
    });
    expect(rMove3.recorded).toBe(true);

    // 缩放 2 格 = 64px -> 需要备份
    const resized2 = [makeCard("c1", 0.1, 0.1, 384, 280)];
    const rResize2 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: base,
      afterCards: resized2,
      reason: "manual_resize",
      viewport: VP,
      nowMs: 4000,
    });
    expect(rResize2.recorded).toBe(true);
  });

  it("挤动其他卡片、跨页或改变显隐/折叠时即使位移很小也会备份", () => {
    const cardA = makeCard("c1", 0.1, 0.1);
    const cardB = makeCard("c2", 0.5, 0.5);
    const bothMoved = [
      makeCard("c1", 0.1 + 32 / 1920, 0.1),
      makeCard("c2", 0.5 + 32 / 1920, 0.5),
    ];
    expect(
      appendLayoutHistorySnapshot({
        history: [],
        beforeCards: [cardA, cardB],
        afterCards: bothMoved,
        reason: "manual_drag",
        viewport: VP,
        nowMs: 1000,
      }).recorded,
    ).toBe(true);

    const crossPage = [{ ...cardA, desktopLayout: { ...cardA.desktopLayout, page: 1 } }];
    expect(
      appendLayoutHistorySnapshot({
        history: [],
        beforeCards: [{ ...cardA, desktopLayout: { ...cardA.desktopLayout, page: 0 } }],
        afterCards: crossPage,
        reason: "manual_drag",
        viewport: VP,
        nowMs: 2000,
      }).recorded,
    ).toBe(true);

    const collapsed = [{ ...cardA, collapsed: true }];
    expect(
      appendLayoutHistorySnapshot({
        history: [],
        beforeCards: [cardA],
        afterCards: collapsed,
        reason: "manual_drag",
        viewport: VP,
        nowMs: 3000,
      }).recorded,
    ).toBe(true);
  });

  it("30 秒会话窗口内合并连续有效调整，返回同一引用且不刷新时间", () => {
    const start = [makeCard("c1", 0.1, 0.1)];
    const moved1 = [makeCard("c1", 0.3, 0.2)];
    const moved2 = [makeCard("c1", 0.5, 0.4)];
    const r1 = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: start,
      afterCards: moved1,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000,
    });
    expect(r1.recorded).toBe(true);
    const firstUpdatedAt = r1.history[0].updatedAt;

    const r2 = appendLayoutHistorySnapshot({
      history: r1.history,
      beforeCards: moved1,
      afterCards: moved2,
      reason: "manual_drag",
      viewport: VP,
      nowMs: 10_000 + MANUAL_MERGE_WINDOW_MS - 1000,
      lastManualSessionAtMs: r1.nextManualSessionAtMs,
    });
    expect(r2.recorded).toBe(false);
    expect(r2.history).toBe(r1.history);
    expect(r2.history[0].updatedAt).toBe(firstUpdatedAt);
    expect(r2.nextManualSessionAtMs).toBe(10_000 + MANUAL_MERGE_WINDOW_MS - 1000);

    const r3 = appendLayoutHistorySnapshot({
      history: r2.history,
      beforeCards: moved2,
      afterCards: [makeCard("c1", 0.7, 0.6)],
      reason: "manual_drag",
      viewport: VP,
      nowMs: (r2.nextManualSessionAtMs ?? 0) + MANUAL_MERGE_WINDOW_MS + 500,
      lastManualSessionAtMs: r2.nextManualSessionAtMs,
    });
    expect(r3.recorded).toBe(true);
    expect(r3.history).toHaveLength(2);
  });

  it("同主题 + 同视口最近快照内容一致时自动跳过重复记录", () => {
    const cards = [makeCard("c1", 0.2, 0.2)];
    const first = appendLayoutHistorySnapshot({
      history: [],
      beforeCards: cards,
      afterCards: [makeCard("c1", 0.4, 0.3)],
      reason: "theme_switch",
      viewport: VP,
      theme: { id: "classic-b", name: "经典 B" },
      nowMs: 1000,
    });
    const dup = appendLayoutHistorySnapshot({
      history: first.history,
      beforeCards: cards,
      afterCards: [makeCard("c1", 0.4, 0.3)],
      reason: "theme_switch",
      viewport: VP,
      theme: { id: "classic-b", name: "经典 B" },
      nowMs: 2000,
    });
    expect(dup.recorded).toBe(false);
    expect(dup.history).toBe(first.history);

    // 手动保存始终留档
    const manualSave = appendLayoutHistorySnapshot({
      history: first.history,
      beforeCards: cards,
      afterCards: [makeCard("c1", 0.4, 0.3)],
      reason: "manual_save",
      viewport: VP,
      theme: { id: "classic-b", name: "经典 B" },
      nowMs: 3000,
    });
    expect(manualSave.recorded).toBe(true);
  });
});
