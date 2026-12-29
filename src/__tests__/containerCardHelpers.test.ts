// 通用容器卡片纯函数单元测试：分组拆分、去重合并、同名异路径提示与批量跨卡移动
import { describe, expect, it } from "vitest";
import {
  applyMoveCardItems,
  getItemLocalPath,
  groupItemsByType,
  mergeUniqueCardItems,
  parseContainerItemsDrag,
  serializeContainerItemsDrag,
} from "../shared/containerCardHelpers";
import type { CardInstance, CardItem } from "../shared/types";

function makeItem(overrides: Partial<CardItem> & Pick<CardItem, "id" | "type" | "title">): CardItem {
  return {
    createdAt: "2026-12-27T00:00:00.000Z",
    updatedAt: "2026-12-27T00:00:00.000Z",
    ...overrides,
  };
}

function makeContainer(id: string, title: string, items: CardItem[]): CardInstance {
  return {
    id,
    kind: "container",
    title,
    items,
    hidden: false,
    pinnedInDrawer: true,
    desktopLayout: { xPct: 0.1, yPct: 0.1, width: 320, height: 280 },
    drawerOrder: 0,
  };
}

describe("containerCardHelpers", () => {
  it("getItemLocalPath 提取 tool / folder / file 路径并忽略 url", () => {
    expect(
      getItemLocalPath(
        makeItem({
          id: "t1",
          type: "tool",
          title: "App",
          toolConfig: { path: "D:\\app.exe", subtype: "exe" },
        }),
      ),
    ).toBe("D:\\app.exe");
    expect(
      getItemLocalPath(
        makeItem({ id: "f1", type: "folder", title: "Work", targetPath: "D:\\work" }),
      ),
    ).toBe("D:\\work");
    expect(
      getItemLocalPath(
        makeItem({ id: "u1", type: "url", title: "GitHub", url: "https://github.com" }),
      ),
    ).toBeNull();
  });

  it("groupItemsByType 按稳定顺序拆分非空类型分组", () => {
    const groups = groupItemsByType([
      makeItem({ id: "u1", type: "url", title: "Docs", url: "https://example.com" }),
      makeItem({ id: "f1", type: "folder", title: "Dir", targetPath: "D:\\dir" }),
      makeItem({
        id: "t1",
        type: "tool",
        title: "Tool",
        toolConfig: { path: "D:\\tool.exe", subtype: "exe" },
      }),
      makeItem({ id: "f2", type: "folder", title: "Dir2", targetPath: "D:\\dir2" }),
    ]);

    expect(groups.map((g) => [g.type, g.items.length])).toEqual([
      ["tool", 1],
      ["folder", 2],
      ["url", 1],
    ]);
  });

  it("mergeUniqueCardItems 按路径规范化去重，同时保留同名异路径项并给出提示", () => {
    const base = [
      makeItem({
        id: "a1",
        type: "tool",
        title: "VS Code",
        toolConfig: { path: "D:\\VSCode\\Code.exe", subtype: "exe" },
      }),
    ];
    const incoming = [
      // 同路径（仅大小写和斜杠不同）→ 去重跳过
      makeItem({
        id: "b1",
        type: "tool",
        title: "VS Code Copy",
        toolConfig: { path: "d:/vscode/code.exe", subtype: "exe" },
      }),
      // 同名但路径不同 → 必须保留并标记同名提示
      makeItem({
        id: "b2",
        type: "tool",
        title: "VS Code",
        toolConfig: { path: "E:\\Apps\\VSCode\\Code.exe", subtype: "exe" },
      }),
    ];

    const res = mergeUniqueCardItems(base, incoming);
    expect(res.addedCount).toBe(1);
    expect(res.skippedDuplicates).toBe(1);
    expect(res.merged.map((i) => i.id)).toEqual(["a1", "b2"]);
    expect(res.sameTitleConflicts).toEqual(["VS Code"]);
  });

  it("serialize/parseContainerItemsDrag 安全校验载荷", () => {
    const raw = serializeContainerItemsDrag("card-a", ["i1", "i2"]);
    expect(parseContainerItemsDrag(raw)).toEqual({
      sourceCardId: "card-a",
      itemIds: ["i1", "i2"],
    });
    expect(parseContainerItemsDrag("{bad")).toBeNull();
    expect(parseContainerItemsDrag(JSON.stringify({ sourceCardId: "a", itemIds: [] }))).toBeNull();
  });

  it("applyMoveCardItems 仅允许 container 之间批量原子移动并去重", () => {
    const item1 = makeItem({
      id: "i1",
      type: "folder",
      title: "Work",
      targetPath: "D:\\work",
    });
    const item2 = makeItem({
      id: "i2",
      type: "url",
      title: "Site",
      url: "https://example.com",
    });
    const dup = makeItem({
      id: "i3",
      type: "url",
      title: "Site Dup",
      url: "https://example.com",
    });
    const cards = [
      makeContainer("c1", "源", [item1, item2]),
      makeContainer("c2", "目标", [dup]),
      { ...makeContainer("n1", "随笔", []), kind: "notes" as const },
    ];

    // 禁止移入非通用卡片
    expect(applyMoveCardItems(cards, "c1", "n1", ["i1"])).toBeNull();

    const moved = applyMoveCardItems(cards, "c1", "c2", ["i1", "i2"]);
    expect(moved).not.toBeNull();
    expect(moved!.movedCount).toBe(1);
    expect(moved!.skippedDuplicates).toBe(1);
    expect(moved!.nextCards.find((c) => c.id === "c1")?.items).toEqual([]);
    expect(moved!.nextCards.find((c) => c.id === "c2")?.items.map((i) => i.id)).toEqual([
      "i3",
      "i1",
    ]);
  });
});
