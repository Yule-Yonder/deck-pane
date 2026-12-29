import { describe, expect, it } from "vitest";
import type { CardInstance, CardItem, ToolLaunchConfig } from "../shared/types";
import { buildWorkspaceEntries, resolveWorkspaceLaunch } from "../shared/workspaceEntries";

function item(id: string, fields: Partial<CardItem> = {}): CardItem {
  return {
    id, type: "file", title: "手册", targetPath: "C:\\示例\\手册.pdf",
    createdAt: "", updatedAt: "", ...fields,
  };
}

function app(fields: Partial<ToolLaunchConfig> = {}): CardItem {
  return item("app", {
    type: "tool", title: "画板", targetPath: undefined,
    toolConfig: { path: "D:\\示例 软件\\画板.exe", subtype: "exe", ...fields },
  });
}

function card(items: CardItem[] = [app()], fields: Partial<CardInstance> = {}): CardInstance {
  return {
    id: "card-1", title: "日常", kind: "container", hidden: false, items,
    desktopLayout: { xPct: 0, yPct: 0, width: 304, height: 240 },
    drawerOrder: 0, pinnedInDrawer: false, ...fields,
  };
}

function expectExcluded(cards: CardInstance[]) {
  expect(buildWorkspaceEntries(cards)).toEqual([]);
  for (const c of cards) {
    for (const i of c.items) expect(resolveWorkspaceLaunch(cards, c.id, i.id)).toBeNull();
  }
}

describe("沙箱工作区入口", () => {
  it("仅投影必要字段，保持原顺序，抽屉隐藏不影响桌面", () => {
    const cards = [card([
      app({ workingDir: "d:/示例 软件/" }),
      item("doc", { subtitle: "其他信息", tags: ["标签"], iconCacheKey: "图标" }),
      item("dir", { title: "目录", type: "folder", targetPath: "D:\\" }),
      item("link", { title: "快捷方式", targetPath: "C:/示例/示例.LNK" }),
    ], { hiddenInDrawer: true, pluginConfig: { tileView: "grid" } })];
    expect(buildWorkspaceEntries(cards)).toStrictEqual([{
      id: "card-1", title: "日常", items: [
        { id: "app", title: "画板", kind: "app" },
        { id: "doc", title: "手册", kind: "file" },
        { id: "dir", title: "目录", kind: "folder" },
        { id: "link", title: "快捷方式", kind: "app" },
      ],
    }]);
    expect(resolveWorkspaceLaunch(cards, "card-1", "app")).toStrictEqual({
      path: "D:\\示例 软件\\画板.exe", openFolder: false, workingDir: "d:/示例 软件/",
    });
    expect(resolveWorkspaceLaunch(cards, "card-1", "dir")).toStrictEqual({ path: "D:\\", openFolder: true });
    expect(resolveWorkspaceLaunch(cards, "card-1", "doc")).toStrictEqual({ path: "C:\\示例\\手册.pdf", openFolder: false });
    expect(resolveWorkspaceLaunch(cards, "card-1", "link")).toStrictEqual({ path: "C:/示例/示例.LNK", openFolder: false });
  });

  it("拒绝私密、隐藏和非核心容器，包括伪装为容器的插件卡", () => {
    const variants: Partial<CardInstance>[] = [
      { hidden: true }, { pluginTypeId: "mail" }, { pluginTypeId: "other" },
      { kind: "vault" }, { kind: "mail" }, { kind: "plugin" }, { kind: "notes" },
      { kind: "folder_mirror" }, { pluginConfig: { privacy: true } },
    ];
    for (const fields of variants) expectExcluded([card([app()], fields)]);
    expectExcluded([{ ...card(), ...{ private: true } }]);
    expectExcluded([card([{ ...app(), ...{ hidden: true } }])]);
  });

  it("不投影保险箱、随笔、网址以及混合了这些引用的文件", () => {
    expectExcluded([card([
      item("vault", { type: "vault" }), item("note", { type: "note" }), item("url", { type: "url" }),
      item("mixed", { vaultId: "vault-1" }), item("mixed2", { noteFile: "笔记" }),
      item("mixed3", { url: "https://example.invalid" }), item("mixed4", { toolConfig: app().toolConfig }),
    ])]);
  });

  it("标题和 ID 不得携带路径，拒绝空 ID 和空标题", () => {
    for (const text of ["", " ", "D:\\文件夹", "路径 C:/资料", "\\\\共享\\目录", "换\n行"]) {
      expectExcluded([card([item(text)])]);
      expectExcluded([card([item("i", { title: text })])]);
      expectExcluded([card([app()], { id: text })]);
      expectExcluded([card([app()], { title: text })]);
    }
  });

  it("先识别歧义再过滤，跨卡同名 ID 按所属卡定位", () => {
    expectExcluded([card(), card([], { hidden: true }), card()]);
    expectExcluded([card([app(), item("app", { type: "vault" })])]);
    const cards = [card(), card([item("app")], { id: "card-2" })];
    expect(buildWorkspaceEntries(cards)).toHaveLength(2);
    expect(resolveWorkspaceLaunch(cards, "card-2", "app")?.path).toBe("C:\\示例\\手册.pdf");
    expect(resolveWorkspaceLaunch(cards, "other", "app")).toBeNull();
    expect(resolveWorkspaceLaunch(cards, "card-1", "other")).toBeNull();
  });

  it("拒绝显式脚本、非本机路径、设备名、路径穿越和备用数据流", () => {
    for (const path of [
      "D:demo.exe", "\\\\共享\\demo.lnk", "\\\\?\\D:\\demo.exe", "https://example.invalid/a.exe",
      "shell:AppsFolder", "%TEMP%\\a.exe", "D:/a/../a.exe", "D:/a/./a.exe", "D:/a.exe:b.exe",
      "D:/a./b.exe", "D:/nul.exe", "D:/a?.exe", "D:/a\u0000.exe", "D:/a.exe ",
      "D:/a.CMD", "D:/b.Ps1", "D:/run.vbs", "D:/demo.bat", "D:/demo.js", "D:/demo.sh",
    ]) {
      expectExcluded([card([app({ path }), item("file", { targetPath: path })])]);
    }
    expectExcluded([card([item("folder", { type: "folder", targetPath: "\\\\共享\\目录" })])]);
  });

  it("仅接受无参数且不需额外权限的 exe 或 lnk，工作目录必须为自身父目录", () => {
    const invalid: Partial<ToolLaunchConfig>[] = [
      { args: "--示例" }, { runAsAdmin: true }, { silent: true }, { subtype: "script" },
      { subtype: "web" }, { path: "D:/a.txt" }, { workingDir: "C:\\其他" }, { workingDir: "D:" },
    ];
    for (const fields of invalid) expectExcluded([card([app(fields)])]);
    const cards = [card([app({ path: "D:/示例.LNK", workingDir: "D:\\" })])];
    expect(resolveWorkspaceLaunch(cards, "card-1", "app")?.workingDir).toBe("D:\\");
  });

  it("每次启动都重新检查当前卡片，不信任旧清单", () => {
    const cards = [card()];
    const [entry] = buildWorkspaceEntries(cards);
    const id = entry.items[0].id;
    cards[0].items[0] = app({ args: "参数" });
    expect(resolveWorkspaceLaunch(cards, entry.id, id)).toBeNull();
    cards[0].items[0] = app();
    cards[0].hidden = true;
    expect(resolveWorkspaceLaunch(cards, entry.id, id)).toBeNull();
    expect(resolveWorkspaceLaunch([], entry.id, id)).toBeNull();
  });
});
