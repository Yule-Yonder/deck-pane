// ContainerCard 增强交互测试：本机路径失效角标、按类型拆分、合并弹窗与跨通用卡批量条目拖拽
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContainerCardActionsProvider } from "../shared/containerCardContext";
import {
  CONTAINER_CARD_MERGE_DROP_EVENT,
  CONTAINER_CARD_MERGE_HOVER_EVENT,
  findMergeTargetInBaseCards,
  isPointInCardCenterMergeZone,
} from "../shared/containerCardDragMerge";
import {
  CONTAINER_ITEMS_MIME,
  serializeContainerItemsDrag,
} from "../shared/containerCardHelpers";
import type { CardInstance } from "../shared/types";

const ipcMocks = vi.hoisted(() => ({
  checkLocalPathsExist: vi.fn(),
  copyVaultSecretAndScheduleClear: vi.fn(),
  fetchUrlMetadata: vi.fn(),
  launchTool: vi.fn(),
  openFolderOrTerminal: vi.fn(),
}));

vi.mock("../shared/ipc", () => ({
  checkLocalPathsExist: ipcMocks.checkLocalPathsExist,
  copyVaultSecretAndScheduleClear: ipcMocks.copyVaultSecretAndScheduleClear,
  fetchUrlMetadata: ipcMocks.fetchUrlMetadata,
  launchTool: ipcMocks.launchTool,
  openFolderOrTerminal: ipcMocks.openFolderOrTerminal,
}));

vi.mock("../components/CardShell", () => ({
  CardShell: ({
    card,
    extraHeaderActions,
    children,
  }: {
    card: CardInstance;
    extraHeaderActions?: React.ReactNode;
    children: React.ReactNode;
  }) => (
    <section data-td-card={card.kind} data-card-id={card.id}>
      <header>
        <span>{card.title}</span>
        {extraHeaderActions}
      </header>
      {children}
    </section>
  ),
}));

vi.mock("../components/ModalPortal", () => ({
  ModalPortal: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../components/AddEntryPopover", () => ({
  AddEntryPopover: () => null,
}));

vi.mock("../components/CardSettingsModal", () => ({
  CardSettingsModal: () => null,
}));

import { ContainerCard } from "../components/ContainerCard";

const cardA: CardInstance = {
  id: "c-a",
  kind: "container",
  title: "开发工具",
  items: [
    {
      id: "i-tool",
      type: "tool",
      title: "缺失工具.exe",
      toolConfig: { path: "Z:\\missing.exe", subtype: "exe" },
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    },
    {
      id: "i-dir",
      type: "folder",
      title: "workspace",
      targetPath: "D:\\workspace",
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    },
  ],
  hidden: false,
  pinnedInDrawer: true,
  desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 280 },
  drawerOrder: 0,
};

const cardB: CardInstance = {
  id: "c-b",
  kind: "container",
  title: "常用入口",
  items: [
    {
      id: "i-url",
      type: "url",
      title: "GitHub",
      url: "https://github.com",
      createdAt: "2026-12-27T00:00:00.000Z",
      updatedAt: "2026-12-27T00:00:00.000Z",
    },
  ],
  hidden: false,
  pinnedInDrawer: true,
  desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 280 },
  drawerOrder: 1,
};

describe("ContainerCard 增强功能", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    ipcMocks.checkLocalPathsExist.mockResolvedValue({
      "Z:\\missing.exe": false,
      "D:\\workspace": true,
    });
  });

  afterEach(cleanup);

  it("保留标题栏齿轮、标记失效路径并支持多选与拆分/合并弹窗", async () => {
    const splitContainerCard = vi.fn(() => 2);
    const mergeContainerCards = vi.fn(() => ({
      addedCount: 1,
      skippedDuplicates: 0,
      sameTitleConflicts: [],
    }));
    const moveCardItems = vi.fn(() => ({ movedCount: 2, skippedDuplicates: 0 }));

    render(
      <ContainerCardActionsProvider
        value={{
          containerCards: [cardA, cardB],
          moveCardItems,
          splitContainerCard,
          mergeContainerCards,
        }}
      >
        <ContainerCard
          card={cardA}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </ContainerCardActionsProvider>,
    );

    // 标题栏保留卡片设置齿轮
    expect(screen.getByTitle("卡片设置")).toBeInTheDocument();

    // 失效路径显示失效角标与提示
    await waitFor(() => {
      expect(screen.getByText("失效")).toBeInTheDocument();
    });
    expect(screen.getByText("· 1 项失效")).toBeInTheDocument();

    // 按类型拆分弹窗确认
    fireEvent.click(screen.getByTestId("container-split-btn"));
    expect(screen.getByRole("dialog", { name: "按类型拆分通用卡片" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "拆分（2 张）" }));
    expect(splitContainerCard).toHaveBeenCalledWith("c-a", ["tool", "folder"], true);

    // 合并弹窗确认
    fireEvent.click(screen.getByTestId("container-merge-btn"));
    fireEvent.click(screen.getByText("常用入口"));
    fireEvent.click(screen.getByRole("button", { name: "确认合并" }));
    expect(mergeContainerCards).toHaveBeenCalledWith("c-a", ["c-b"], false);

    // 接收跨通用卡批量条目拖放
    const dropZone = screen.getByText("2 个条目").closest("div.min-h-full")!;
    fireEvent.drop(dropZone, {
      dataTransfer: {
        getData: (mime: string) =>
          mime === CONTAINER_ITEMS_MIME
            ? serializeContainerItemsDrag("c-b", ["i-url"])
            : "",
        files: [],
      },
    });
    expect(moveCardItems).toHaveBeenCalledWith("c-b", "c-a", ["i-url"]);
  });

  it("整卡拖动中央热区判定与悬停/松手合并确认事件联动", async () => {
    expect(
      isPointInCardCenterMergeZone(
        { left: 100, top: 100, width: 300, height: 200 },
        250,
        200,
      ),
    ).toBe(true);
    // 四周 20% 边缘留给常规布局拖动，不误触发合并
    expect(
      isPointInCardCenterMergeZone(
        { left: 100, top: 100, width: 300, height: 200 },
        110,
        200,
      ),
    ).toBe(false);

    render(
      <ContainerCardActionsProvider
        value={{
          containerCards: [cardA, cardB],
          moveCardItems: vi.fn(() => null),
          splitContainerCard: vi.fn(() => 0),
          mergeContainerCards: vi.fn(() => null),
        }}
      >
        <ContainerCard
          card={cardA}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </ContainerCardActionsProvider>,
    );

    fireEvent(
      window,
      new CustomEvent(CONTAINER_CARD_MERGE_HOVER_EVENT, {
        detail: { sourceCardId: "c-b", targetCardId: "c-a" },
      }),
    );
    expect(screen.getByText("松开以合并到「开发工具」")).toBeInTheDocument();

    fireEvent(
      window,
      new CustomEvent(CONTAINER_CARD_MERGE_DROP_EVENT, {
        detail: { sourceCardId: "c-b", targetCardId: "c-a" },
      }),
    );
    expect(screen.getByRole("dialog", { name: "合并通用卡片" })).toBeInTheDocument();
  });

  it("findMergeTargetInBaseCards 仅匹配同页未隐藏的另一张通用卡中央 60% 热区", () => {
    const viewport = { width: 1000, height: 800 };
    const noteCard: CardInstance = {
      ...cardB,
      id: "c-note",
      kind: "notes",
      desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 280, page: 0 },
    };
    const otherPageCard: CardInstance = {
      ...cardB,
      id: "c-page1",
      desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 280, page: 1 },
    };
    const hiddenCard: CardInstance = {
      ...cardB,
      id: "c-hidden",
      hidden: true,
      desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 280, page: 0 },
    };
    const targetCard: CardInstance = {
      ...cardB,
      desktopLayout: { xPct: 0.5, yPct: 0.1, width: 320, height: 280, page: 0 },
    };
    const baseCards = [cardA, noteCard, otherPageCard, hiddenCard, targetCard];
    const resolvePage = (c: CardInstance) => c.desktopLayout.page ?? 0;

    // 命中目标卡中央（left=500, top=80, w=320, h=280 → 中心 660, 220）
    expect(
      findMergeTargetInBaseCards(baseCards, "c-a", 0, 660, 220, viewport, resolvePage),
    ).toBe("c-b");
    // 落在四周 20% 边缘（left=500..564），留给常规避让，不触发合并
    expect(
      findMergeTargetInBaseCards(baseCards, "c-a", 0, 520, 220, viewport, resolvePage),
    ).toBeNull();
    // 落在源卡自身不触发合并
    expect(
      findMergeTargetInBaseCards(baseCards, "c-a", 0, 260, 220, viewport, resolvePage),
    ).toBeNull();
    // 跨页不匹配
    expect(
      findMergeTargetInBaseCards(baseCards, "c-a", 2, 660, 220, viewport, resolvePage),
    ).toBeNull();
  });

  it("跨通用卡 Pointer Events 条目拖拽支持单条、批量移动与 Esc 取消", async () => {
    const moveCardItems = vi.fn(() => ({ movedCount: 1, skippedDuplicates: 0 }));
    const { container } = render(
      <ContainerCardActionsProvider
        value={{
          containerCards: [cardA, cardB],
          moveCardItems,
          splitContainerCard: vi.fn(() => 0),
          mergeContainerCards: vi.fn(() => null),
        }}
      >
        <ContainerCard
          card={cardA}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <ContainerCard
          card={cardB}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </ContainerCardActionsProvider>,
    );

    const cardBSection = container.querySelector<HTMLElement>(
      'section[data-td-card="container"][data-card-id="c-b"]',
    )!;
    const origElementFromPoint = document.elementFromPoint;
    Object.defineProperty(document, "elementFromPoint", {
      configurable: true,
      value: () => cardBSection,
    });

    const firePointer = (
      target: Document | Node | Element | Window,
      type: "pointerdown" | "pointermove" | "pointerup",
      clientX: number,
      clientY: number,
      button = 0,
    ) => {
      // jsdom 未实现 PointerEvent（Testing Library 会退化为普通 Event 丢失 button/clientX）
      const evt = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        button,
        clientX,
        clientY,
      });
      fireEvent(target, evt);
    };

    try {
      const toolRow = screen
        .getByText("缺失工具.exe")
        .closest<HTMLElement>('[data-item-id="i-tool"]')!;

      // 位移未达阈值时不触发拖拽
      firePointer(toolRow, "pointerdown", 10, 10);
      firePointer(window, "pointermove", 12, 12);
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')).toBeNull();
      firePointer(window, "pointerup", 12, 12);
      expect(moveCardItems).not.toHaveBeenCalled();

      // 单条指针拖拽到目标卡 c-b
      firePointer(toolRow, "pointerdown", 10, 10);
      firePointer(window, "pointermove", 400, 120);
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')?.textContent).toBe(
        "移动「缺失工具.exe」",
      );
      expect(screen.getByText("松开移入「常用入口」")).toBeInTheDocument();
      firePointer(window, "pointerup", 400, 120);
      expect(moveCardItems).toHaveBeenCalledWith("c-a", "c-b", ["i-tool"]);
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')).toBeNull();

      // Esc 取消拖拽不触发移动
      moveCardItems.mockClear();
      firePointer(toolRow, "pointerdown", 10, 10);
      firePointer(window, "pointermove", 400, 120);
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')).not.toBeNull();
      fireEvent.keyDown(window, { key: "Escape" });
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')).toBeNull();
      firePointer(window, "pointerup", 400, 120);
      expect(moveCardItems).not.toHaveBeenCalled();

      // 多选后批量拖拽
      fireEvent.click(screen.getAllByRole("button", { name: "多选" })[0]);
      fireEvent.click(toolRow);
      fireEvent.click(
        screen.getByText("workspace").closest<HTMLElement>('[data-item-id="i-dir"]')!,
      );
      firePointer(toolRow, "pointerdown", 10, 10);
      firePointer(window, "pointermove", 400, 120);
      expect(document.querySelector('[data-td-item-drag-ghost="true"]')?.textContent).toBe(
        "移动 2 项",
      );
      firePointer(window, "pointerup", 400, 120);
      expect(moveCardItems).toHaveBeenCalledWith("c-a", "c-b", ["i-tool", "i-dir"]);
    } finally {
      Object.defineProperty(document, "elementFromPoint", {
        configurable: true,
        value: origElementFromPoint,
      });
    }
  });
});
