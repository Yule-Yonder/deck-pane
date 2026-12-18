// Stage 4 控制岛（BottomCapsuleDock）、环境时钟（AmbientClock）、悬浮球扩展与安全区布局测试
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AmbientClock } from "../components/AmbientClock";
import { BottomCapsuleDock } from "../components/BottomCapsuleDock";
import { OrbPluginSkin } from "../components/orb/OrbPluginSkin";
import { findEmptyDesktopSlot } from "../shared/layoutEngine";
import { arrangeMinimalSymmetricLayout } from "../shared/pagination";
import type { OrbSkinAssets } from "../shared/orbSkin";
import type { CardInstance } from "../shared/types";

afterEach(() => {
  cleanup();
});

function makeCard(
  id: string,
  overrides: Partial<CardInstance> = {},
): CardInstance {
  return {
    id,
    kind: "plugin",
    pluginTypeId: "todo-list",
    title: id,
    pinnedInDrawer: false,
    hidden: false,
    drawerOrder: 0,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 220 },
    items: [],
    ...overrides,
  };
}

describe("AmbientClock 环境时钟微件", () => {
  it("visible=false 不渲染，visible=true 显示 HH:MM 与日期且完全可穿透", () => {
    const { rerender } = render(<AmbientClock visible={false} />);
    expect(screen.queryByTestId("ambient-clock")).toBeNull();

    rerender(<AmbientClock visible={true} styleMode="thin" />);
    const clock = screen.getByTestId("ambient-clock");
    expect(clock.className).toContain("pointer-events-none");
    expect(clock.hasAttribute("data-hit-region")).toBe(false);
    expect(clock.textContent).toMatch(/\d{2}:\d{2}/);
    expect(clock.textContent).toMatch(/\d+月\d+日\s+星期[日一二三四五六]/);
  });
});

describe("BottomCapsuleDock 底部胶囊控制岛", () => {
  const baseProps = {
    currentPage: 0,
    pageCount: 2,
    pageNames: { "0": "极简桌面", "1": "磨砂玻璃" },
    pageCardCounts: [3, 2],
    pageThumbs: [
      { page: 0, rects: [{ x: 8, y: 10, width: 30, height: 40 }], empty: false },
      { page: 1, rects: [{ x: 20, y: 15, width: 35, height: 30 }], empty: false },
    ],
    canRemoveCurrentPage: false,
    allCardsHidden: false,
    allCardsCollapsed: false,
    ambientClockEnabled: true,
    onPageChange: vi.fn(),
    onAddPage: vi.fn(),
    onRemovePage: vi.fn(),
    onToggleCollapseAll: vi.fn(),
    onToggleHideAll: vi.fn(),
    onToggleAmbientClock: vi.fn(),
    onNewCard: vi.fn(),
    onCycleTheme: vi.fn(),
    onOpenSettings: vi.fn(),
  };

  it("支持页卡点击切换、悬停缩略图、全折叠与收起为小胶囊", () => {
    const onPageChange = vi.fn();
    const onToggleCollapseAll = vi.fn();
    const onToggleAmbientClock = vi.fn();
    render(
      <BottomCapsuleDock
        {...baseProps}
        onPageChange={onPageChange}
        onToggleCollapseAll={onToggleCollapseAll}
        onToggleAmbientClock={onToggleAmbientClock}
      />,
    );

    const dock = screen.getByTestId("bottom-capsule-dock");
    expect(dock.getAttribute("data-hit-region")).toBe("orb");

    // 悬停第 2 页出现缩略图，点击切换页码
    fireEvent.mouseEnter(screen.getByTestId("dock-page-1"));
    expect(screen.getByTestId("dock-page-preview")).toBeTruthy();
    fireEvent.click(screen.getByTestId("dock-page-1"));
    expect(onPageChange).toHaveBeenCalledWith(1);

    // 一键折叠全部卡片与切换环境时钟
    fireEvent.click(screen.getByTestId("dock-toggle-collapse-all"));
    expect(onToggleCollapseAll).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("dock-toggle-ambient"));
    expect(onToggleAmbientClock).toHaveBeenCalledTimes(1);

    // 最小化再还原
    fireEvent.click(screen.getByTestId("dock-minimize-pill"));
    expect(screen.getByTestId("dock-expand-pill").textContent).toContain("1/2");
    fireEvent.click(screen.getByTestId("dock-expand-pill"));
    expect(screen.getByTestId("dock-page-0")).toBeTruthy();

    // “更多”菜单不再提供布局重置 / 恢复推荐尺寸入口
    fireEvent.click(screen.getByTestId("dock-more-toggle"));
    expect(screen.getByTestId("dock-more-popover")).toBeTruthy();
    expect(screen.getByTestId("dock-action-new-card")).toBeTruthy();
    expect(screen.getByTestId("dock-action-cycle-theme")).toBeTruthy();
    expect(screen.getByTestId("dock-action-settings")).toBeTruthy();
    expect(screen.queryByTestId("dock-action-align")).toBeNull();
    expect(screen.queryByTestId("dock-action-reset-sizes")).toBeNull();
    expect(screen.queryByText("整理布局")).toBeNull();
    expect(screen.queryByText("重置布局")).toBeNull();
    expect(screen.queryByText("恢复推荐尺寸")).toBeNull();
  });
});

describe("OrbPluginSkin 象限防出界与扩展动作支持", () => {
  it("随坐标标出象限并分发 toggle-collapse-all 与 toggle-ambient", () => {
    const onAction = vi.fn();
    const skin: OrbSkinAssets = {
      id: "test.halo",
      name: "Halo",
      html: `
        <button data-orb="drag" type="button">orb</button>
        <div data-orb="panel">
          <div data-orb="actions">
            <button data-action="toggle-collapse-all" type="button">collapse</button>
            <button data-action="toggle-ambient" type="button">clock</button>
          </div>
          <button data-orb="collapse" type="button">fold</button>
        </div>
      `,
      css: "",
      tokens: {},
    };

    render(
      <OrbPluginSkin
        skin={skin}
        xPct={0.92}
        yPct={0.86}
        data={{
          pages: [
            {
              index: 0,
              name: "P1",
              cardCount: 1,
              thumb: { page: 0, rects: [], empty: true },
            },
          ],
          currentPage: 0,
          explicitPages: 1,
          allCardsHidden: false,
        }}
        onMove={vi.fn()}
        onMoveEnd={vi.fn()}
        onPageChange={vi.fn()}
        onAddPage={vi.fn()}
        onRemovePage={vi.fn()}
        onAction={onAction}
      />,
    );

    const wrapper = screen.getByTestId("orb-plugin-skin");
    expect(wrapper.dataset.orbQuadrantX).toBe("right");
    expect(wrapper.dataset.orbQuadrantY).toBe("bottom");

    fireEvent.click(screen.getByText("collapse"));
    fireEvent.click(screen.getByText("clock"));
    expect(onAction).toHaveBeenCalledWith("toggle-collapse-all");
    expect(onAction).toHaveBeenCalledWith("toggle-ambient");

    fireEvent.click(screen.getByText("fold"));
    expect(screen.getByTestId("orb-plugin-skin-root").dataset.orbCollapsed).toBe("true");
  });
});

describe("安全区避让与 minimal-symmetric 对称留白编排", () => {
  it("findEmptyDesktopSlot 尊重 top/bottom safeInsets 避开时钟与底部控制岛", () => {
    const slot = findEmptyDesktopSlot(
      [],
      { width: 300, height: 220 },
      { width: 1440, height: 900 },
      { safeInsets: { top: 116, bottom: 76 } },
    );
    const topPx = slot.yPct * 900;
    expect(topPx).toBeGreaterThanOrEqual(116);
    expect(topPx + 220).toBeLessThanOrEqual(900 - 76 + 1);
  });

  it("arrangeMinimalSymmetricLayout 将整理卡放左侧、业务卡靠右避开时钟并留白中央", () => {
    const cards: CardInstance[] = [
      makeCard("org", {
        kind: "plugin",
        pluginTypeId: "desktop-organizer",
        desktopLayout: { xPct: 0.02, yPct: 0.1, width: 380, height: 500 },
      }),
      makeCard("todo-1", {
        desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 220 },
      }),
      makeCard("notes-1", {
        kind: "notes",
        desktopLayout: { xPct: 0.5, yPct: 0.5, width: 320, height: 180 },
      }),
    ];

    const res = arrangeMinimalSymmetricLayout(cards, { width: 1600, height: 900 });
    expect(res).not.toBeNull();
    const org = res!.cards.find((c) => c.id === "org")!;
    const todo = res!.cards.find((c) => c.id === "todo-1")!;
    expect(org.desktopLayout.canvasY).toBeGreaterThanOrEqual(116);
    expect(todo.desktopLayout.canvasY).toBeGreaterThanOrEqual(116);
    // 右栏卡片向右靠边，给中景留出呼吸视野
    expect(todo.desktopLayout.xPct * 1600).toBeGreaterThan(1000);
  });
});
