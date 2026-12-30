import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ReminderSettingsPanel, isExpiredOnceReminder } from "../components/ReminderSettingsPanel";
import type { ReminderView } from "../shared/ipc";
import { DEFAULT_DOCK_SETTINGS } from "../shared/themeEngine";

const ipc = vi.hoisted(() => ({
  reminderQuery: vi.fn(),
  reminderDelete: vi.fn(),
  reminderAct: vi.fn(),
  reminderCreateTest: vi.fn(),
  capsuleShow: vi.fn(),
  openReminderTarget: vi.fn(),
  listenRemindersUpdated: vi.fn(),
}));

vi.mock("../shared/ipc", () => ({
  reminderQuery: ipc.reminderQuery,
  reminderDelete: ipc.reminderDelete,
  reminderAct: ipc.reminderAct,
  reminderCreateTest: ipc.reminderCreateTest,
  capsuleShow: ipc.capsuleShow,
  openReminderTarget: ipc.openReminderTarget,
  listenRemindersUpdated: ipc.listenRemindersUpdated,
}));

function sampleRows(): ReminderView[] {
  return [
    {
      id: "expired-1",
      producerCardId: "card-ai",
      producerEntryId: "e1",
      sourceKind: "ai",
      title: "AI 任务完成",
      kind: "once",
      fireAt: "2026-12-20T10:00:00+08:00",
      nextFireAt: null,
      state: "active",
      occurrences: [],
    },
    {
      id: "recurring-1",
      producerCardId: "card-todo",
      producerEntryId: "e2",
      sourceKind: "card",
      sourceName: "Todo 待办",
      title: "workbuddy签到",
      kind: "recurring",
      fireAt: null,
      nextFireAt: "2099-01-01T11:00:00+08:00",
      state: "active",
      occurrences: [{ at: "2026-12-26T11:00:00+08:00", state: "fired" }],
    },
    {
      id: "paused-1",
      producerCardId: "card-todo",
      producerEntryId: "e3",
      sourceKind: "card",
      title: "已暂停提醒",
      kind: "once",
      fireAt: "2099-01-02T12:00:00+08:00",
      nextFireAt: null,
      state: "paused",
      occurrences: [],
    },
    {
      id: "archived-1",
      producerCardId: "card-todo",
      producerEntryId: "e4",
      sourceKind: "card",
      title: "历史归档提醒",
      kind: "once",
      fireAt: "2026-12-10T09:00:00+08:00",
      nextFireAt: null,
      state: "archived",
      occurrences: [],
    },
  ];
}

describe("ReminderSettingsPanel", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    ipc.reminderQuery.mockResolvedValue(sampleRows());
    ipc.reminderDelete.mockResolvedValue(undefined);
    ipc.reminderAct.mockResolvedValue(undefined);
    ipc.capsuleShow.mockResolvedValue(undefined);
    ipc.listenRemindersUpdated.mockResolvedValue(() => {});
  });

  it("isExpiredOnceReminder 仅判定 active 一次性过期记录", () => {
    const [expired, recurring, paused, archived] = sampleRows();
    expect(isExpiredOnceReminder(expired)).toBe(true);
    expect(isExpiredOnceReminder(recurring)).toBe(false);
    expect(isExpiredOnceReminder(paused)).toBe(false);
    expect(isExpiredOnceReminder(archived)).toBe(false);
  });

  it("默认显示通道与勿扰并支持立即预览胶囊，切换到管理页签可清理过期/归档与完成未处理周期提醒", async () => {
    render(
      <ReminderSettingsPanel
        settings={DEFAULT_DOCK_SETTINGS}
        onUpdateSettings={vi.fn()}
      />,
    );

    expect(await screen.findByText("提醒通道")).toBeInTheDocument();
    fireEvent.click(screen.getByTestId("reminder-capsule-preview"));
    await waitFor(() => expect(ipc.capsuleShow).toHaveBeenCalledWith(220, 44));

    const manageTab = await screen.findByTestId("reminder-section-manage");
    await waitFor(() => expect(manageTab.textContent).toContain("1 过期"));
    fireEvent.click(manageTab);

    expect(screen.getByTestId("reminder-stat-pending").textContent).toContain("1");
    expect(screen.getByTestId("reminder-stat-expired").textContent).toContain("1");
    expect(screen.getByTestId("reminder-stat-paused").textContent).toContain("1");
    expect(screen.getByTestId("reminder-stat-archived").textContent).toContain("1");

    // 全部视图下归档组默认折叠
    expect(screen.queryByTestId("reminder-manage-row-archived-1")).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId("reminder-toggle-archived"));
    expect(screen.getByTestId("reminder-manage-row-archived-1")).toBeInTheDocument();

    // 周期提醒存在未处理 fired 时可点「完成本次」
    fireEvent.click(screen.getByTestId("reminder-done-recurring-1"));
    await waitFor(() =>
      expect(ipc.reminderAct).toHaveBeenCalledWith({
        id: "recurring-1",
        occurrenceAt: "2026-12-26T11:00:00+08:00",
        action: "done",
      }),
    );

    // 清理已过期一次性（行内二次确认）
    fireEvent.click(screen.getByTestId("reminder-clean-expired"));
    fireEvent.click(screen.getByTestId("reminder-confirm-clean-expired"));
    await waitFor(() => expect(ipc.reminderDelete).toHaveBeenCalledWith("expired-1"));

    // 清空归档
    fireEvent.click(screen.getByTestId("reminder-clean-archived"));
    fireEvent.click(screen.getByTestId("reminder-confirm-clean-archived"));
    await waitFor(() => expect(ipc.reminderDelete).toHaveBeenCalledWith("archived-1"));
  });
});
