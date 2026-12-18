// FloatingStack 弹出菜单外部点击/穿透桌面点击/失焦自动收起回归测试
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardShell } from "../components/CardShell";
import { computeCardSettingsPlacement } from "../components/CardSettingsModal";
import { FloatingStack } from "../components/FloatingStack";
import {
  DESKTOP_OUTSIDE_CLICK_EVENT,
  type DesktopOutsideClickDetail,
} from "../shared/useDesktopOutsideDismiss";
import type { CardInstance } from "../shared/types";

const setDesktopOutsideClickWatchMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    setDesktopOutsideClickWatch: setDesktopOutsideClickWatchMock,
  };
});

const baseProps = {
  xPct: 0.1,
  yPct: 0.85,
  currentPage: 0,
  pageCount: 3,
  explicitPages: 3,
  pageCardCounts: [2, 1, 1],
  canRemoveCurrentPage: false,
  onMove: vi.fn(),
  onMoveEnd: vi.fn(),
  onPageChange: vi.fn(),
  onAddPage: vi.fn(),
  onRemovePage: vi.fn(),
  onNewCard: vi.fn(),
  onCycleTheme: vi.fn(),
  onAlignDesktop: vi.fn(),
  onToggleHideAllCards: vi.fn(),
  onOpenSettings: vi.fn(),
};

function dispatchNativeOutsideClick(detail: DesktopOutsideClickDetail) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent<DesktopOutsideClickDetail>(DESKTOP_OUTSIDE_CLICK_EVENT, {
        detail,
      }),
    );
  });
}

function pinOpenPanel() {
  const handle = screen.getByTestId("floating-orb-handle");
  fireEvent.mouseDown(handle, { button: 0, clientX: 60, clientY: 600 });
  fireEvent.mouseUp(window);
  return screen.getByTestId("floating-stack-panel");
}

afterEach(() => {
  cleanup();
  setDesktopOutsideClickWatchMock.mockClear();
});

describe("FloatingStack 外部点击自动收起", () => {
  it("点击外部 DOM 元素（即便该元素阻止 mousedown 冒泡）能立即收起，同时维护原生监听引用计数", async () => {
    render(
      <div>
        <button
          type="button"
          data-testid="outside-stop-prop"
          onMouseDown={(e) => e.stopPropagation()}
        >
          外部卡片按钮
        </button>
        <FloatingStack {...baseProps} />
      </div>,
    );

    expect(setDesktopOutsideClickWatchMock).not.toHaveBeenCalled();

    pinOpenPanel();
    expect(screen.getByTestId("floating-stack-panel")).toBeInTheDocument();
    expect(setDesktopOutsideClickWatchMock).toHaveBeenLastCalledWith(true);

    // 外部卡片内部阻止了 mousedown 冒泡，捕获阶段仍应立即收起
    fireEvent.mouseDown(screen.getByTestId("outside-stop-prop"));
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();
    await vi.waitFor(() => {
      expect(setDesktopOutsideClickWatchMock).toHaveBeenLastCalledWith(false);
    });
  });

  it("悬停展开态未锁定时，点击外部区域同样自动收起", () => {
    render(
      <div>
        <div data-testid="outside-blank">外部区域</div>
        <FloatingStack {...baseProps} />
      </div>,
    );

    fireEvent.mouseEnter(screen.getByTestId("floating-orb"));
    expect(screen.getByTestId("floating-stack-panel")).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByTestId("outside-blank"));
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();
  });

  it("窗口失焦（点击插件 iframe 或切换其他应用窗口）时自动收起", () => {
    render(<FloatingStack {...baseProps} />);
    pinOpenPanel();
    expect(screen.getByTestId("floating-stack-panel")).toBeInTheDocument();

    fireEvent.blur(window);
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();
  });

  it("收到桌面穿透区原生外部点击事件时收起，且首帧命中面板内部坐标不误关、被上层应用遮挡时无条件收起", () => {
    render(<FloatingStack {...baseProps} />);
    const panel = pinOpenPanel();
    const anchor = screen.getByTestId("floating-orb");

    vi.spyOn(anchor, "getBoundingClientRect").mockReturnValue(
      new DOMRect(30, 560, 56, 56),
    );
    vi.spyOn(panel, "getBoundingClientRect").mockReturnValue(
      new DOMRect(98, 260, 430, 360),
    );

    // 非遮挡态且坐标落在面板矩形内（防首帧上报延迟竞态）：保持展开
    dispatchNativeOutsideClick({ clientX: 200, clientY: 360, occluded: false });
    expect(screen.getByTestId("floating-stack-panel")).toBeInTheDocument();

    // 非遮挡态且坐标落在空白桌面穿透区：立即收起
    dispatchNativeOutsideClick({ clientX: 800, clientY: 120, occluded: false });
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();

    // 再次展开：当被上层其他应用窗口遮挡（occluded=true）时，即使坐标重叠面板也必须收起
    const reopenedPanel = pinOpenPanel();
    vi.spyOn(reopenedPanel, "getBoundingClientRect").mockReturnValue(
      new DOMRect(98, 260, 430, 360),
    );
    dispatchNativeOutsideClick({ clientX: 200, clientY: 360, occluded: true });
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();
  });

  it("编辑页名态按 Escape 仅退出编辑，不误关闭 FloatingStack 面板", () => {
    render(<FloatingStack {...baseProps} />);
    const panel = pinOpenPanel();

    const stack = panel.querySelector(".fs-stack")!;
    fireEvent.doubleClick(stack);
    const renameInput = panel.querySelector<HTMLInputElement>("input.fs-rename");
    expect(renameInput).not.toBeNull();

    // 首次按 Escape 仅取消页名编辑，面板保持展开
    fireEvent.keyDown(renameInput!, { key: "Escape" });
    expect(panel.querySelector("input.fs-rename")).toBeNull();
    expect(screen.getByTestId("floating-stack-panel")).toBeInTheDocument();

    // 退出编辑态后再按 Escape 才关闭面板
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByTestId("floating-stack-panel")).toBeNull();
  });

  it("展开菜单使用 SVG 矢量图标且文字说明精简为 4 字短语", () => {
    render(
      <FloatingStack
        {...baseProps}
        onResetRecommendedSizes={vi.fn()}
        allCardsHidden={false}
      />,
    );
    const panel = pinOpenPanel();
    const expectedLabels: Record<string, string> = {
      "orb-action-new-card": "新建卡片",
      "orb-action-cycle-theme": "切换主题",
      "orb-action-align-desktop": "整理布局",
      "orb-action-reset-recommended-sizes": "推荐尺寸",
      "orb-action-toggle-hide-all": "隐藏卡片",
      "orb-action-open-settings": "设置中心",
    };

    for (const [testId, label] of Object.entries(expectedLabels)) {
      const btn = screen.getByTestId(testId);
      expect(btn).toHaveTextContent(label);
      expect(btn.querySelector("svg")).not.toBeNull();
    }
    expect(panel.textContent).not.toContain("•••");
  });
});

describe("CardSettingsModal 智能侧边定位算法", () => {
  it("优先停靠在卡片右侧外沿，右侧不足时自动翻转至左侧，窄屏时居中且不出界", () => {
    const panel = { width: 348, height: 420 };
    const desktop = { width: 1440, height: 900 };

    // 1. 左侧卡片 -> 优先右侧停靠
    const rightSide = computeCardSettingsPlacement(
      { left: 24, top: 80, right: 444, bottom: 560, width: 420, height: 480 },
      panel,
      desktop,
    );
    expect(rightSide.side).toBe("right");
    expect(rightSide.left).toBe(456);
    expect(rightSide.top).toBe(80);

    // 2. 右侧卡片 -> 右侧空间不足，自动翻转至卡片左侧
    const leftSide = computeCardSettingsPlacement(
      { left: 1000, top: 600, right: 1400, bottom: 880, width: 400, height: 280 },
      panel,
      desktop,
    );
    expect(leftSide.side).toBe("left");
    expect(leftSide.left).toBe(1000 - 12 - 348);
    expect(leftSide.top).toBeLessThanOrEqual(900 - 420 - 14);

    // 3. 窄屏抽屉 -> 居中显示并限制在安全边距内
    const narrow = computeCardSettingsPlacement(
      { left: 16, top: 40, right: 384, bottom: 440, width: 368, height: 400 },
      panel,
      { width: 420, height: 700 },
    );
    expect(narrow.side).toBe("center");
    expect(narrow.left).toBeGreaterThanOrEqual(14);
    expect(narrow.left + panel.width).toBeLessThanOrEqual(420 - 14);
  });
});

describe("CardShell 抽屉隔离与缩放边界回归", () => {
  const sampleCard: CardInstance = {
    id: "card-shell-reg",
    kind: "notes",
    title: "回归卡片",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: {
      xPct: 0.1,
      yPct: 0.1,
      width: 304,
      height: 240,
      colSpan: 10,
      rowSpan: 8,
    },
    drawerOrder: 0,
  };

  it("CardShell 抽屉模式展开卡片菜单时不注册桌面穿透区监听，避免覆写桌面 outside_click_armed", () => {
    render(
      <CardShell
        card={sampleCard}
        layoutLocked={false}
        variant="drawer"
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>抽屉内容</div>
      </CardShell>,
    );

    fireEvent.click(screen.getByTitle("卡片选项"));
    expect(screen.getByText("隐藏卡片")).toBeInTheDocument();
    expect(setDesktopOutsideClickWatchMock).not.toHaveBeenCalled();
  });

  it("CardShell 点击缩放手柄但未改变尺寸直接松手时，不调用 onUpdateLayout(..., true)", () => {
    const onUpdateLayout = vi.fn();
    render(
      <CardShell
        card={sampleCard}
        layoutLocked={false}
        variant="desktop"
        onUpdateCard={vi.fn()}
        onUpdateLayout={onUpdateLayout}
        onDeleteCard={vi.fn()}
      >
        <div>桌面内容</div>
      </CardShell>,
    );

    const resizeHandle = screen.getByTitle("拖拽调整卡片尺寸");
    fireEvent.mouseDown(resizeHandle, { clientX: 400, clientY: 320 });
    fireEvent.mouseUp(window);
    expect(onUpdateLayout).not.toHaveBeenCalled();
  });
});
