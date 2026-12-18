// Minimal Frameless v3（方向 3）集成与交互回归测试
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  BuiltinPluginCard,
  computeOrganizerIconGridCapacity,
  DesktopOrganizerNativeCard,
} from "../components/BuiltinPluginCards";
import { DeclarativeCardHost } from "../components/DeclarativeCardHost";
import { MailCard } from "../components/MailCard";
import { OrbPluginSkin } from "../components/orb/OrbPluginSkin";
import { CardLayerProvider } from "../shared/cardLayer";
import type { LoadedPlugin } from "../shared/ipc";
import { arrangeMinimalSymmetricLayout } from "../shared/pagination";
import {
  BUILTIN_FALLBACK_THEMES,
  applyThemeTokens,
  resolveThemeAppearance,
} from "../shared/themeEngine";
import type { CardInstance } from "../shared/types";

const ipcMocks = vi.hoisted(() => ({
  runQuickCommand: vi.fn(async () => ({ exitCode: 0, stdout: "clean", stderr: "" })),
  listDesktopShortcuts: vi.fn(async () => [
    { name: "VS Code", path: "C:\\Apps\\Code.exe", kind: "app" as const },
    { name: "DocsFolder", path: "D:\\Docs", kind: "folder" as const },
    { name: "GitHub", path: "https://github.com", kind: "url" as const },
  ]),
}));

vi.mock("../shared/ipc", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../shared/ipc")>();
  return {
    ...actual,
    isTauriRuntime: () => false,
    runQuickCommand: ipcMocks.runQuickCommand,
    listDesktopShortcuts: ipcMocks.listDesktopShortcuts,
    setDesktopIconsHidden: vi.fn(async () => undefined),
    loadSettings: vi.fn(async () => ({
      reminders: { defaultLeadMinutes: 0 },
    })),
    queryMailOverview: vi.fn(async () => ({
      totalUnread: 2,
      accounts: [{ id: "acc-1", label: "工作邮箱", email: "me@test.com", colorHex: "#0284c7" }],
      messages: [
        {
          accountId: "acc-1",
          uid: 101,
          subject: "评审方向 3 异形卡片",
          sender: "team@test.com",
          recipients: "me@test.com",
          dateDisplay: "10:02",
          dateTs: 1700000000,
          seen: false,
          folder: "inbox",
        },
      ],
    })),
    privacyStatus: vi.fn(async () => ({
      mail: { unlockedUntil: Date.now() / 1000 + 600, needPassword: false },
      vault: { unlockedUntil: Date.now() / 1000 + 600, needPassword: false },
    })),
    listenPrivacyUpdated: vi.fn(async () => () => {}),
    listenMailUpdated: vi.fn(async () => () => {}),
    listenDrawerShown: vi.fn(async () => () => {}),
    listenRemindersUpdated: vi.fn(async () => () => {}),
    reminderQuery: vi.fn(async () => []),
  };
});

afterEach(() => {
  cleanup();
  applyThemeTokens(document, BUILTIN_FALLBACK_THEMES[0].tokens, "", {
    appearance: resolveThemeAppearance(BUILTIN_FALLBACK_THEMES[0]),
  });
});

function applyMinimalV3() {
  const theme = BUILTIN_FALLBACK_THEMES.find((t) => t.id === "minimal-frameless")!;
  applyThemeTokens(document, theme.tokens, theme.css, {
    appearance: resolveThemeAppearance(theme),
  });
}

function makeBuiltinPlugin(pluginId: string, typeId: string): LoadedPlugin {
  return {
    manifest: {
      apiVersion: "1.0",
      id: pluginId,
      name: pluginId,
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: [
          {
            typeId,
            title: typeId,
            entry: "",
            rendering: "native",
            defaultSize: { width: 320, height: 240 },
          },
        ],
      },
    },
    pluginDir: "D:/bundled/" + pluginId,
    themes: [],
    source: "builtin",
  };
}

function makeCard(overrides: Partial<CardInstance>): CardInstance {
  return {
    id: "card-1",
    kind: "plugin",
    title: "测试卡片",
    items: [],
    hidden: false,
    pinnedInDrawer: false,
    desktopLayout: { xPct: 0.5, yPct: 0.2, width: 320, height: 240 },
    drawerOrder: 0,
    ...overrides,
  };
}

describe("Minimal Frameless v3（方向 3）卡片多态与分区布局", () => {
  it("MailCard 在 minimal-frameless 下呈现紧凑胶囊条，点击弹窗/写信，抽屉内强制回退完整态", async () => {
    applyMinimalV3();
    const mailCard = makeCard({
      id: "mail-1",
      kind: "plugin",
      pluginTypeId: "mail",
      title: "邮箱聚合",
      desktopLayout: { xPct: 0.7, yPct: 0.5, width: 320, height: 52 },
    });

    const onUpdateLayout = vi.fn();
    const { unmount } = render(
      <CardLayerProvider value={{ getCardZIndex: () => 20, bringToFront: vi.fn() }}>
        <MailCard
          card={mailCard}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={onUpdateLayout}
          onDeleteCard={vi.fn()}
        />
      </CardLayerProvider>,
    );

    expect(await screen.findByTestId("mail-compact-pill")).toBeInTheDocument();
    // 空白拖拽留白区不得被按钮 flex-1 吞掉：按住拖拽 spacer 应触发桌面位移更新
    const dragSpacer = screen.getByTestId("mail-compact-drag-spacer");
    fireEvent.mouseDown(dragSpacer, { clientX: 200, clientY: 100 });
    fireEvent.mouseMove(window, { clientX: 264, clientY: 132 });
    fireEvent.mouseUp(window);
    expect(onUpdateLayout).toHaveBeenCalled();

    fireEvent.click(screen.getByTestId("mail-compact-toggle"));
    expect(await screen.findByTestId("mail-compact-popover")).toHaveAttribute(
      "data-hit-region",
      "modal",
    );
    expect(await screen.findByText("评审方向 3 异形卡片")).toBeInTheDocument();
    // 主题 D 的邮箱浮层必须复用完整邮箱能力：业务导航、账号筛选与设置入口不得缺失
    expect(screen.getByTestId("mail-business-nav")).toBeInTheDocument();
    expect(screen.getByTestId("mail-nav-inbox")).toBeInTheDocument();
    expect(screen.getByTestId("mail-nav-sent")).toBeInTheDocument();
    expect(screen.getByTestId("mail-nav-drafts")).toBeInTheDocument();
    expect(screen.getByTestId("mail-nav-contacts")).toBeInTheDocument();
    expect(screen.getByTestId("mail-account-tab-all")).toBeInTheDocument();
    expect(screen.getByTestId("mail-account-tab-acc-1")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("mail-nav-drafts"));
    expect(await screen.findByTestId("mail-drafts-empty")).toBeInTheDocument();
    expect(screen.getByTestId("mail-compact-config")).toBeInTheDocument();

    unmount();

    // 抽屉态强制回退标准完整卡
    render(
      <CardLayerProvider value={{ getCardZIndex: () => 20, bringToFront: vi.fn() }}>
        <MailCard
          card={mailCard}
          layoutLocked={false}
          variant="drawer"
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </CardLayerProvider>,
    );
    expect(screen.queryByTestId("mail-compact-pill")).toBeNull();
  });

  it("快捷命令与 Todo 在贴纸态下提供直达胶囊/收起月历，并支持 ⋯ 菜单覆盖单卡形态", async () => {
    applyMinimalV3();
    const onUpdateCard = vi.fn();

    const cmdCard = makeCard({
      id: "cmd-1",
      pluginTypeId: "quick-commands",
      title: "快捷命令台",
      desktopLayout: { xPct: 0.7, yPct: 0.6, width: 340, height: 54 },
      pluginConfig: {
        commands: [{ id: "c1", label: "Git 状态", command: "git status -s" }],
      },
    });
    const todoCard = makeCard({
      id: "todo-1",
      pluginTypeId: "todo-list",
      title: "Todo 待办",
      appearanceVariant: "compact",
      desktopLayout: { xPct: 0.7, yPct: 0.1, width: 320, height: 176 },
      pluginConfig: {
        todos: [{ id: "t1", text: "验收方向3", priority: "high", done: false }],
      },
    });

    render(
      <CardLayerProvider value={{ getCardZIndex: () => 20, bringToFront: vi.fn() }}>
        <BuiltinPluginCard
          card={cmdCard}
          plugin={makeBuiltinPlugin("builtin.commands", "quick-commands")}
          layoutLocked={false}
          onUpdateCard={onUpdateCard}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
        <BuiltinPluginCard
          card={todoCard}
          plugin={makeBuiltinPlugin("builtin.todo", "todo-list")}
          layoutLocked={false}
          onUpdateCard={onUpdateCard}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </CardLayerProvider>,
    );

    expect(screen.getByTestId("commands-compact-strip")).toBeInTheDocument();
    // 新主题下点击胶囊命令条先弹出二次确认（运行方式选择），默认推荐终端运行（silent=false）
    fireEvent.click(screen.getByTestId("commands-compact-run-c1"));
    expect(screen.getByTestId("commands-compact-confirm")).toHaveAttribute("data-hit-region", "modal");
    fireEvent.click(screen.getByTestId("commands-confirm-terminal"));
    await waitFor(() => {
      expect(ipcMocks.runQuickCommand).toHaveBeenCalledWith(
        "git status -s",
        null,
        false,
        expect.any(String),
      );
    });
    // 也支持二次确认框内主动选用静默运行（silent=true）
    fireEvent.click(screen.getByTestId("commands-compact-run-c1"));
    fireEvent.click(screen.getByTestId("commands-confirm-silent"));
    await waitFor(() => {
      expect(ipcMocks.runQuickCommand).toHaveBeenCalledWith(
        "git status -s",
        null,
        true,
        expect.any(String),
      );
    });
    fireEvent.click(screen.getByTestId("commands-compact-more"));
    expect(screen.getByTestId("commands-compact-popover")).toHaveAttribute("data-hit-region", "modal");

    expect(screen.getByTestId("todo-compact-sticker")).toBeInTheDocument();
    expect(screen.getByText("验收方向3")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("todo-compact-calendar-btn"));
    expect(screen.getByTestId("todo-compact-popover")).toHaveAttribute("data-hit-region", "modal");

    // 通过 CardShell ⋯ 菜单覆盖单个 Todo 卡片为「完整」形态
    const moreBtns = screen.getAllByTitle("卡片选项");
    fireEvent.click(moreBtns[1]);
    fireEvent.click(screen.getByTestId("card-appearance-standard-todo-1"));
    expect(onUpdateCard).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "todo-1",
        appearanceVariant: "standard",
        desktopLayout: expect.objectContaining({ width: 340, height: 360 }),
      }),
    );
  });

  it("桌面快捷整理支持 categoryFilter 分区筛选，DeclarativeCardHost 注入实时时钟文本", async () => {
    applyMinimalV3();
    const folderPartition = makeCard({
      id: "org-folder",
      pluginTypeId: "desktop-organizer",
      title: "常用目录",
      pluginConfig: { categoryFilter: "folder" },
    });
    render(
      <DesktopOrganizerNativeCard
        card={folderPartition}
        onUpdateCard={vi.fn()}
        compactVariant
      />,
    );

    expect(await screen.findByText("DocsFolder")).toBeInTheDocument();
    expect(screen.queryByText("VS Code")).toBeNull();
    // 极简主题整理卡直接露出刷新图标按钮，无需展开「工具」子栏即可重新扫描桌面文件
    const beforeScans = ipcMocks.listDesktopShortcuts.mock.calls.length;
    fireEvent.click(screen.getByTestId("organizer-compact-refresh"));
    await waitFor(() => {
      expect(ipcMocks.listDesktopShortcuts.mock.calls.length).toBeGreaterThan(beforeScans);
    });

    render(
      <DeclarativeCardHost
        card={makeCard({ id: "clk-1", pluginTypeId: "desktop-clock", title: "雪镜时钟" })}
        plugin={makeBuiltinPlugin("builtin.themes", "desktop-clock")}
        cardType={{
          typeId: "desktop-clock",
          title: "雪镜时钟",
          entry: "cards/clock.html",
          rendering: "declarative",
          defaultSize: { width: 148, height: 148 },
        }}
        themeTokens={BUILTIN_FALLBACK_THEMES[1].tokens}
        fallbackHtml='<div class="dial"><span data-widget-value="time"></span><span data-widget-value="seconds"></span><span data-widget-value="date"></span></div>'
      />,
    );

    const timeNode = document.querySelector('[data-widget-value="time"]');
    const secondsNode = document.querySelector('[data-widget-value="seconds"]');
    expect(timeNode?.textContent).toMatch(/^\d{2}:\d{2}$/);
    expect(secondsNode?.textContent).toMatch(/^:\d{2}$/);
  });

  it("OrbPluginSkin 支持点击球体锁定展开与再次点击/Esc 收起，arrangeMinimalSymmetricLayout 环绕零重叠", () => {
    const onAction = vi.fn();
    render(
      <OrbPluginSkin
        skin={{
          id: "builtin.orb-halo",
          name: "微光星环",
          html: '<div data-orb="panel">面板<button data-orb="collapse">×</button><div data-orb="actions"><button data-action="new-card">+</button></div></div><button data-orb="drag">1/1</button>',
          css: "",
          tokens: {},
        }}
        xPct={0.94}
        yPct={0.85}
        data={{
          pages: [{ index: 0, name: "主页", cardCount: 5, thumb: { page: 0, empty: false, rects: [] } }],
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

    const ball = document.querySelector('[data-orb="drag"]')!;
    const root = screen.getByTestId("orb-plugin-skin-root");
    fireEvent.pointerDown(ball, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerUp(window);
    expect(root.getAttribute("data-orb-open")).toBe("true");

    // 鼠标移出后因点击锁定仍保持展开
    fireEvent.mouseLeave(screen.getByTestId("orb-plugin-skin"));
    expect(root.getAttribute("data-orb-open")).toBe("true");

    // 按 Esc 收起
    fireEvent.keyDown(window, { key: "Escape" });
    expect(root.getAttribute("data-orb-open")).toBe("false");

    // 7 张真实卡片经过 arrangeMinimalSymmetricLayout 环绕构图：时钟圆形(192×192)与密码保险箱正方形(192×192)右上并列，Todo 为长矩形(396×220)
    const cards: CardInstance[] = [
      makeCard({ id: "org", pluginTypeId: "desktop-organizer", desktopLayout: { xPct: 0, yPct: 0, width: 380, height: 600 } }),
      makeCard({ id: "clk", pluginTypeId: "desktop-clock", desktopLayout: { xPct: 0.7, yPct: 0.05, width: 148, height: 148 } }),
      makeCard({ id: "vlt", kind: "vault", desktopLayout: { xPct: 0.85, yPct: 0.05, width: 300, height: 220 } }),
      makeCard({ id: "todo", pluginTypeId: "todo-list", desktopLayout: { xPct: 0.7, yPct: 0.25, width: 320, height: 340 } }),
      makeCard({ id: "mail", pluginTypeId: "mail", desktopLayout: { xPct: 0.7, yPct: 0.4, width: 320, height: 320 } }),
      makeCard({ id: "cmd", pluginTypeId: "quick-commands", desktopLayout: { xPct: 0.7, yPct: 0.6, width: 320, height: 240 } }),
      makeCard({ id: "note", kind: "notes", desktopLayout: { xPct: 0.7, yPct: 0.8, width: 320, height: 260 } }),
    ];

    const arranged = arrangeMinimalSymmetricLayout(
      cards,
      { width: 1440, height: 810 },
      { top: 24, bottom: 20, left: 24, right: 24 },
    );
    expect(arranged).not.toBeNull();
    const outOrg = arranged!.cards.find((c) => c.id === "org")!;
    const outMail = arranged!.cards.find((c) => c.id === "mail")!;
    const outClk = arranged!.cards.find((c) => c.id === "clk")!;
    const outVault = arranged!.cards.find((c) => c.id === "vlt")!;
    const outTodo = arranged!.cards.find((c) => c.id === "todo")!;
    expect(outOrg.desktopLayout.width).toBe(432);
    expect(outOrg.desktopLayout.height).toBeLessThanOrEqual(400);
    expect(outMail.desktopLayout.width).toBe(368);
    expect(outMail.desktopLayout.height).toBe(48);
    expect(outClk.desktopLayout.width).toBe(176);
    expect(outClk.desktopLayout.height).toBe(176);
    expect(outVault.desktopLayout.width).toBe(176);
    expect(outVault.desktopLayout.height).toBe(176);
    expect(outVault.desktopLayout.canvasY).toBe(outClk.desktopLayout.canvasY);
    expect(Math.round(outVault.desktopLayout.xPct * 1440)).toBe(
      Math.round(outClk.desktopLayout.xPct * 1440) + 176 + 16,
    );
    expect(outTodo.desktopLayout.width).toBe(368);
    expect(outTodo.desktopLayout.height).toBe(208);

    // 整理卡内部 icon-only 展示条数随卡片尺寸动态计算（而非写死 12 条）
    const capSmall = computeOrganizerIconGridCapacity(296, 152, 74);
    const capDefault = computeOrganizerIconGridCapacity(416, 300, 74);
    const capLarge = computeOrganizerIconGridCapacity(596, 412, 74);
    expect(capSmall.pageSize).toBeLessThan(capDefault.pageSize);
    expect(capDefault.pageSize).toBe(12);
    expect(capLarge.pageSize).toBeGreaterThan(capDefault.pageSize);
    expect(capLarge.cols).toBe(6);
    expect(capLarge.rows).toBe(4);
  });
});
