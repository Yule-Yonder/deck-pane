// Theme Pack v2 底座原语回归测试：CardShell 状态挂钩、EntryRow 语义标记、icon-only 整理分栏
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardShell } from "../components/CardShell";
import { EntryRow } from "../components/EntryRow";
import { DesktopOrganizerNativeCard } from "../components/BuiltinPluginCards";
import { applyThemeTokens, resolveThemeAppearance } from "../shared/themeEngine";
import type { CardInstance } from "../shared/types";

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    listDesktopShortcuts: vi.fn(async () =>
      Array.from({ length: 15 }, (_, idx) => ({
        name: `App ${idx + 1}`,
        path: `C:/Apps/App${idx + 1}.lnk`,
        kind: "app",
        iconDataUrl: "",
        iconCacheKey: "",
      })),
    ),
  };
});

afterEach(() => {
  cleanup();
  applyThemeTokens(document, {}, "");
});

function makeCard(overrides: Partial<CardInstance> = {}): CardInstance {
  return {
    id: "card-1",
    kind: "plugin",
    pluginTypeId: "todo-list",
    title: "今日待办",
    pinnedInDrawer: false,
    hidden: false,
    collapsed: false,
    drawerOrder: 0,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 240 },
    items: [],
    ...overrides,
  };
}

describe("Stage 3 卡片原语与无框语义挂钩", () => {
  it("CardShell 挂载 data-td-card、data-td-locked、data-collapsed 与操作栏 chrome 标记", () => {
    const card = makeCard({ collapsed: true });
    const { container } = render(
      <CardShell
        card={card}
        layoutLocked={true}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>Body</div>
      </CardShell>,
    );
    const section = container.querySelector("section") as HTMLElement;
    expect(section.dataset.tdCard).toBe("todo-list");
    expect(section.dataset.tdLocked).toBe("true");
    expect(section.dataset.collapsed).toBe("true");
    expect(section.style.boxShadow).toBe("var(--td-card-shadow)");
    expect(
      container.querySelector('[data-td-chrome="title"]')?.textContent,
    ).toContain("今日待办");
    expect(container.querySelector('[data-td-chrome="action"]')).not.toBeNull();
  });

  it("EntryRow 挂载 td-card-item、角标与副标题语义挂钩", () => {
    const { container } = render(
      <EntryRow
        item={{
          id: "entry-1",
          type: "tool",
          title: "VS Code",
          subtitle: "C:/Apps/Code.exe",
          targetPath: "C:/Apps/Code.exe",
          createdAt: "2026-12-14T00:00:00.000Z",
          updatedAt: "2026-12-14T00:00:00.000Z",
        }}
        tileView="flow"
        onLaunch={vi.fn()}
        onOpenTerminal={vi.fn()}
        onCopyVault={vi.fn()}
      />,
    );
    const row = container.querySelector('[data-selectable-tile="true"]');
    expect(row?.className).toContain("td-card-item");
    expect(container.querySelector("[data-td-tile-badge='true']")).not.toBeNull();
    expect(
      container.querySelector("[data-td-tile-subtitle='true']"),
    ).not.toBeNull();
  });

  it("DesktopOrganizerNativeCard 在 icon-only 模式下启用 12 宫格纯净分页 < • • • >", async () => {
    const appearance = resolveThemeAppearance({
      id: "minimal-frameless",
      name: "极简无框",
      tokens: { "--td-text-primary": "#ffffff" },
      css: "",
      surface: {
        mode: "frameless",
        itemSurface: "bare",
        tileStyle: "icon-only",
        chromeVisibility: "hover",
      },
      chrome: { kind: "bottom-dock" },
      ambient: { clock: true, clockStyle: "thin", scrim: false },
    });
    applyThemeTokens(document, { "--td-text-primary": "#ffffff" }, "", {
      appearance,
    });

    const card = makeCard({
      kind: "plugin",
      pluginTypeId: "desktop-organizer",
      title: "工作",
      desktopLayout: { xPct: 0.1, yPct: 0.1, width: 440, height: 408 },
    });
    render(
      <DesktopOrganizerNativeCard card={card} onUpdateCard={vi.fn()} />,
    );

    expect(await screen.findByText("App 1")).toBeTruthy();
    expect(screen.queryByText("App 15")).toBeNull();
    expect(
      screen.getByTestId("organizer-icon-pagination"),
    ).toBeTruthy();

    fireEvent.click(screen.getByLabelText("下一页快捷方式"));
    expect(await screen.findByText("App 15")).toBeTruthy();
    expect(screen.queryByText("App 1")).toBeNull();
  });
});
