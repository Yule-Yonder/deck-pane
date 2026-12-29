import { describe, expect, it } from "vitest";
import {
  CAPSULE_EXPANDED_BASE,
  CAPSULE_GROUP_HEADER_HEIGHT,
  CAPSULE_ROW_HEIGHT,
  capsuleExpandedHeight,
  capsuleReducer,
  countCapsuleGroupHeaders,
  initialCapsuleState,
} from "../components/CapsuleCard";
import type { ReminderView } from "../shared/ipc";

describe("capture 胶囊状态机", () => {
  it("到点先展开并累计未读", () => {
    const state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    expect(state.visible).toBe(true);
    expect(state.expanded).toBe(true);
    expect(state.unread).toBe(1);
    expect(state.activeId).toBe("r1");
  });

  it("收起后保留未读角标", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "collapse" });
    expect(state.expanded).toBe(false);
    expect(state.visible).toBe(true);
    expect(state.unread).toBe(1);
  });

  it("处理完最后一条就消隐", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "resolved", id: "r1" });
    expect(state.unread).toBe(0);
    expect(state.visible).toBe(false);
    expect(state.expanded).toBe(false);
  });

  it("多条未读不会互相清零", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "due", id: "r1" });
    state = capsuleReducer(state, { type: "due", id: "r2" });
    state = capsuleReducer(state, { type: "resolved", id: "r1" });
    expect(state.unread).toBe(1);
    expect(state.visible).toBe(true);
  });

  it("sync 同步真实未读数量", () => {
    let state = capsuleReducer(initialCapsuleState, { type: "expand" });
    state = capsuleReducer(state, { type: "sync", unread: 3 });
    expect(state.unread).toBe(3);
    expect(state.visible).toBe(true);
    state = capsuleReducer(state, { type: "sync", unread: 0 });
    expect(state.visible).toBe(false);
  });

  it("展开态高度计入分组标题行，避免「今日 + 已逾期」裁切列表项", () => {
    const now = new Date();
    const todayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 9, 0, 0).toISOString();
    const yesterdayAt = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 11, 0, 0).toISOString();
    const make = (id: string, at: string): ReminderView => ({
      id,
      producerCardId: "todo",
      producerEntryId: id,
      title: id,
      kind: "once",
      state: "active",
      nextFireAt: null,
      occurrences: [{ at, state: "fired" }],
    });

    const todayOnly = [make("t1", todayAt)];
    const overdueOnly = [make("o1", yesterdayAt)];
    const mixed = [make("t1", todayAt), make("o1", yesterdayAt), make("o2", yesterdayAt)];

    expect(countCapsuleGroupHeaders(todayOnly)).toBe(0);
    expect(countCapsuleGroupHeaders(overdueOnly)).toBe(1);
    expect(countCapsuleGroupHeaders(mixed)).toBe(2);

    expect(capsuleExpandedHeight(3, 2)).toBe(
      CAPSULE_EXPANDED_BASE + 3 * CAPSULE_ROW_HEIGHT + 2 * CAPSULE_GROUP_HEADER_HEIGHT,
    );
  });
});
