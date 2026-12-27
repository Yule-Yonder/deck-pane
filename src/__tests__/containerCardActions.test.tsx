// ContainerCard 增强交互测试：本机路径失效角标、按类型拆分、合并弹窗与跨通用卡批量条目拖拽
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContainerCardActionsProvider } from "../shared/containerCardContext";
import {
  CONTAINER_CARD_MERGE_DROP_EVENT,
  CONTAINER_CARD_MERGE_HOVER_EVENT,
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
});
