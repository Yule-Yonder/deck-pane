// CapsuleApp 的接线测试：真实走 act() 这条路径，而不是只测 reducer
//
// 这是 M7 修复的关键验证点——真机 bug 的成因是"点按钮后胶囊缩回折叠态"，
// 而那条逻辑活在 CapsuleApp.act 里，reducer 单测覆盖不到。
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMocks = vi.hoisted(() => ({
  loadSettings: vi.fn(),
  listPlugins: vi.fn(async () => []),
  reminderQuery: vi.fn(),
  reminderAct: vi.fn(async () => true),
  capsuleShow: vi.fn(async () => {}),
  capsuleHide: vi.fn(async () => {}),
  revealCard: vi.fn(async () => {}),
  openReminderTarget: vi.fn(async () => {}),
  openSettingsWindow: vi.fn(async () => {}),
  listenReminderDue: vi.fn(async () => () => {}),
  listenRemindersUpdated: vi.fn(async () => () => {}),
  listenSettingsUpdated: vi.fn(async () => () => {}),
}));

const windowMocks = vi.hoisted(() => ({
  setSize: vi.fn(async () => {}),
  destroy: vi.fn(async () => {}),
}));

vi.mock("../shared/ipc", () => ({
  // 组件只用到图标地址解析：测试环境没有 tdicon 协议，直接回退内联 data URL
  resolveShortcutIconSrc: (item: { iconDataUrl?: string | null }) => item.iconDataUrl ?? undefined,
  loadSettings: ipcMocks.loadSettings,
  listPlugins: ipcMocks.listPlugins,
  reminderQuery: ipcMocks.reminderQuery,
  reminderAct: ipcMocks.reminderAct,
  capsuleShow: ipcMocks.capsuleShow,
  capsuleHide: ipcMocks.capsuleHide,
  revealCard: ipcMocks.revealCard,
  openReminderTarget: ipcMocks.openReminderTarget,
  openSettingsWindow: ipcMocks.openSettingsWindow,
  listenReminderDue: ipcMocks.listenReminderDue,
  listenRemindersUpdated: ipcMocks.listenRemindersUpdated,
  listenSettingsUpdated: ipcMocks.listenSettingsUpdated,
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => windowMocks,
  LogicalSize: class {
    constructor(
      public width: number,
      public height: number,
    ) {}
  },
}));

import { CapsuleApp } from "../windows/CapsuleApp";
import { DEFAULT_DOCK_SETTINGS } from "../shared/themeEngine";

const reminder = {
  id: "rem-1",
  producerCardId: "card-todo",
  producerEntryId: "t1",
  title: "喝水",
  kind: "once",
  nextFireAt: new Date(Date.now() + 60_000).toISOString(),
  state: "active",
  occurrences: [],
};

function clickAction(title: string) {
  const button = screen
    .getAllByRole("button")
    .find((node) => node.getAttribute("title") === title);
  if (!button) throw new Error(`找不到按钮：${title}`);
  fireEvent.click(button);
}

describe("CapsuleApp 动作接线", () => {
  beforeEach(() => {
    ipcMocks.loadSettings.mockReset();
    ipcMocks.listPlugins.mockReset();
    ipcMocks.reminderQuery.mockReset();
    ipcMocks.reminderAct.mockReset();
    ipcMocks.capsuleShow.mockReset();
    ipcMocks.capsuleHide.mockReset();
    ipcMocks.revealCard.mockReset();
    ipcMocks.openSettingsWindow.mockReset();
    windowMocks.setSize.mockReset();
    windowMocks.destroy.mockReset();

    ipcMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_DOCK_SETTINGS,
      reminders: { ...DEFAULT_DOCK_SETTINGS.reminders, capsulePinned: false },
    });
    ipcMocks.listPlugins.mockResolvedValue([]);
    ipcMocks.reminderQuery.mockResolvedValue([reminder]);
    ipcMocks.reminderAct.mockResolvedValue(true);
    ipcMocks.capsuleShow.mockResolvedValue(undefined);
    ipcMocks.capsuleHide.mockResolvedValue(undefined);
    ipcMocks.revealCard.mockResolvedValue(undefined);
    ipcMocks.openSettingsWindow.mockResolvedValue(undefined);
    windowMocks.setSize.mockResolvedValue(undefined);
    windowMocks.destroy.mockResolvedValue(undefined);
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("点「稍后」：调用 reminderAct(snooze) 且胶囊保持展开、不隐藏窗口", async () => {
    render(<CapsuleApp />);
    // 展开是由「待处理条数变化」的 effect 触发的，晚于首帧，必须等它落地
    await screen.findByTestId("capsule-expanded");
    expect(screen.getByText("喝水")).toBeInTheDocument();

    clickAction("稍后 10 分钟");

    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ id: "rem-1", action: "snooze", note: expect.any(String) }),
      ),
    );
    // 关键：还有待处理项，不能收起也不能隐藏（这就是真机 bug 的表现）
    await waitFor(() =>
      expect(screen.getByTestId("capsule-expanded")).toBeInTheDocument(),
    );
    expect(ipcMocks.capsuleHide).not.toHaveBeenCalled();
  });

  it("点「跳过」：同样保持展开", async () => {
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("跳过本次");
    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ action: "skip" }),
      ),
    );
    await waitFor(() =>
      expect(screen.getByTestId("capsule-expanded")).toBeInTheDocument(),
    );
    expect(ipcMocks.capsuleHide).not.toHaveBeenCalled();
  });

  it("点击后立刻进入处理中：按钮禁用，刷新完成后恢复", async () => {
    // 让第二次 refresh（动作后的那次）挂住，好观察"处理中"这一帧
    let release: () => void = () => {};
    const blocked = new Promise<void>((resolve) => {
      release = () => resolve();
    });
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder])
      .mockImplementationOnce(async () => {
        await blocked;
        return [reminder];
      });

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("稍后 10 分钟");

    // 动作一发出就禁用四个按钮，并给行打上 busy 标记
    await waitFor(() => {
      const row = screen.getByTestId("capsule-list").firstElementChild;
      expect(row).toHaveAttribute("data-busy", "true");
    });
    for (const title of ["完成", "稍后 10 分钟", "跳过本次", "打开来源"]) {
      const button = screen
        .getAllByRole("button")
        .find((node) => node.getAttribute("title") === title);
      expect(button, `${title} 应被禁用`).toBeDisabled();
    }

    release();
    await waitFor(() => {
      const row = screen.getByTestId("capsule-list").firstElementChild;
      expect(row).not.toHaveAttribute("data-busy");
    });
    const doneButton = screen
      .getAllByRole("button")
      .find((node) => node.getAttribute("title") === "完成");
    expect(doneButton).not.toBeDisabled();
  });

  it("点「完成」且没有其它待办：隐藏胶囊窗口", async () => {
    // 处理完之后查询返回空，模拟"就这一条"
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder])
      .mockResolvedValue([]);
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("完成");
    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({ action: "done" }),
      ),
    );
    await waitFor(() => expect(ipcMocks.capsuleHide).toHaveBeenCalled());
  });

  it("已到点的一次性提醒：完成时携带 fired 的 occurrence_at，处理后从胶囊消失", async () => {
    const now = new Date();
    const firedAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 26, 0);
    const firedIso = firedAt.toISOString();
    const fired = {
      ...reminder,
      kind: "once" as const,
      nextFireAt: null,
      occurrences: [{ at: firedIso, state: "fired" as const }],
    };
    const handled = {
      ...fired,
      occurrences: [{ at: firedIso, state: "done" as const }],
    };
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([fired])
      .mockResolvedValueOnce([handled])
      .mockResolvedValue([]);

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    const hh = String(firedAt.getHours()).padStart(2, "0");
    const mm = String(firedAt.getMinutes()).padStart(2, "0");
    expect(screen.getByText(`已到点 ${hh}:${mm}`)).toBeInTheDocument();

    clickAction("完成");

    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({
          id: "rem-1",
          action: "done",
          // 关键：必须是界面显示的那条触发点，而不是当前时间或 nextFireAt
          occurrenceAt: firedIso,
        }),
      ),
    );
    await waitFor(() => expect(ipcMocks.capsuleHide).toHaveBeenCalled());
  });

  it("周期提醒：既有已触发点又有下次触发点时，动作打在已触发点上", async () => {
    const recurring = {
      ...reminder,
      kind: "recurring" as const,
      nextFireAt: "2026-12-12T18:36:00+08:00",
      occurrences: [{ at: "2026-12-11T18:36:00+08:00", state: "fired" as const }],
    };
    ipcMocks.reminderQuery.mockResolvedValue([recurring]);

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("跳过本次");

    await waitFor(() =>
      expect(ipcMocks.reminderAct).toHaveBeenCalledWith(
        expect.objectContaining({
          action: "skip",
          occurrenceAt: "2026-12-11T18:36:00+08:00",
        }),
      ),
    );
  });

  it("点「打开来源」：打开来源卡片并隐藏胶囊", async () => {
    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("打开来源");
    await waitFor(() =>
      expect(ipcMocks.revealCard).toHaveBeenCalledWith("card-todo"),
    );
    await waitFor(() => expect(ipcMocks.capsuleHide).toHaveBeenCalled());
  });

  it("常驻模式点完最后一条：不隐藏窗口，而是缩回 220×44 居中折叠胶囊", async () => {
    ipcMocks.loadSettings.mockResolvedValue({
      ...DEFAULT_DOCK_SETTINGS,
      reminders: { ...DEFAULT_DOCK_SETTINGS.reminders, capsulePinned: true },
    });
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder])
      .mockResolvedValue([]);

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    ipcMocks.capsuleShow.mockClear();

    clickAction("完成");

    const emptyPill = await screen.findByTestId("capsule-pinned-empty");
    expect(emptyPill.style.width).toBe("220px");
    expect(emptyPill.style.height).toBe("44px");
    expect(ipcMocks.capsuleHide).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(ipcMocks.capsuleShow).toHaveBeenLastCalledWith(220, 44),
    );
  });

  it("2 条提醒消解为 1 条时：仅通过 setSize 调整高度，不重复调用 capsuleShow", async () => {
    const second = { ...reminder, id: "rem-2", producerEntryId: "t2", title: "站会" };
    ipcMocks.reminderQuery
      .mockResolvedValueOnce([reminder, second])
      .mockResolvedValue([second]);

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    ipcMocks.capsuleShow.mockClear();
    windowMocks.setSize.mockClear();

    const doneButtons = screen
      .getAllByRole("button")
      .filter((node) => node.getAttribute("title") === "完成");
    fireEvent.click(doneButtons[0]);

    await waitFor(() => expect(screen.queryByText("喝水")).toBeNull());
    expect(screen.getByText("站会")).toBeInTheDocument();
    expect(ipcMocks.capsuleShow).not.toHaveBeenCalled();
    expect(windowMocks.setSize).toHaveBeenCalledWith(
      expect.objectContaining({ width: 380, height: 108 }),
    );
  });

  it("外部来源附带 openTarget 时点「打开来源」走 openReminderTarget 而不调用 revealCard", async () => {
    const extReminder = {
      ...reminder,
      id: "rem-ext-1",
      producerCardId: "ext:coding-agent",
      producerEntryId: "job-1",
      sourceKind: "external" as const,
      sourceName: "AI Agent",
      openTarget: "https://example.com/report",
      title: "Agent 任务完成",
    };
    ipcMocks.reminderQuery.mockResolvedValue([extReminder]);

    render(<CapsuleApp />);
    await screen.findByTestId("capsule-expanded");
    clickAction("打开来源");
    await waitFor(() =>
      expect(ipcMocks.openReminderTarget).toHaveBeenCalledWith(
        "https://example.com/report",
      ),
    );
    expect(ipcMocks.revealCard).not.toHaveBeenCalled();
  });
});
