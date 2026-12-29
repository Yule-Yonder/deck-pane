import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  launchTool, listDesktopShortcuts, openFolderOrTerminal, readWorkspaceLayoutConfig,
  resolveShortcutIconSrc, saveWorkspaceLayoutConfig,
  type LoadedPlugin, type LoadedTheme,
} from "../shared/ipc";
import {
  createWorkspaceBridge, isWorkspaceTransition, openWorkspaceStore, resolveSandboxLayout, workspaceDesktopChange,
  type SandboxLayout,
} from "../shared/sandboxWorkspace";
import { resolveActiveTheme, resolveAvailableThemes } from "../shared/themeEngine";
import type { CardInstance, WorkspaceLayoutContribution } from "../shared/types";

// 只替换系统调用，权限分发、入口校验、主题解析和存储队列均走宿主实现。
vi.mock("../shared/ipc", () => ({
  launchTool: vi.fn(),
  listDesktopShortcuts: vi.fn(),
  openFolderOrTerminal: vi.fn(),
  readWorkspaceLayoutConfig: vi.fn(),
  resolveShortcutIconSrc: vi.fn(),
  saveWorkspaceLayoutConfig: vi.fn(),
}));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readWorkspaceLayoutConfig).mockResolvedValue({});
  vi.mocked(saveWorkspaceLayoutConfig).mockResolvedValue(undefined);
});

function plugin(id = "demo", overrides: Partial<WorkspaceLayoutContribution> = {}): LoadedPlugin {
  const layout: WorkspaceLayoutContribution = {
    layoutId: "demo.layout", name: "示例工作区", apiVersion: 1, rendering: "sandbox",
    entry: "dist/layout.html", defaultVariant: "compact", ...overrides,
  };
  return {
    pluginDir: "plugins/" + id,
    manifest: {
      apiVersion: "1.0", id, name: "示例", version: "1.0.0",
      permissions: ["workspace.read"], contributes: { workspaceLayouts: [layout] },
    },
    themes: [{
      id: "demo-theme", name: "示例主题", tokens: {}, css: "",
      workspace: { layout: { layoutId: layout.layoutId, config: { sides: 8 } } },
    }],
  };
}

const layout: SandboxLayout = {
  key: "demo-key", pluginId: "demo", layoutId: "demo.layout", entry: "dist/layout.html",
  permissions: [],
};

describe("沙箱工作区挂载", () => {
  it("多插件主题和布局同名时，只使用实际生效主题所属插件的入口和权限", () => {
    const first = plugin("first", { entry: "dist/first.html" });
    first.manifest.permissions = ["shell.launch"];
    const owner = plugin();
    const plugins = [first, owner];
    const enabled = ["first", "demo"];
    const theme = resolveActiveTheme(resolveAvailableThemes(plugins, enabled), "demo-theme");
    const found = resolveSandboxLayout(theme, plugins, enabled);
    expect(found).toMatchObject({
      pluginId: "demo", layoutId: "demo.layout", entry: "dist/layout.html",
      permissions: ["workspace.read"], variant: "compact", options: { sides: 8 },
    });
    expect(resolveSandboxLayout({ ...theme }, plugins, enabled)).toBeNull();
    expect(resolveSandboxLayout(theme, plugins, ["first"])).toBeNull();
    owner.manifest.contributes.workspaceLayouts = [];
    expect(resolveSandboxLayout(theme, plugins, enabled)).toBeNull();
  });

  it("主题指定变体优先，升级版本或修改权限后更换挂载键", () => {
    const owner = plugin();
    const theme = owner.themes[0];
    theme.workspace!.layout!.defaultVariant = "large";
    const resolve = () => resolveSandboxLayout(theme, [owner], ["demo"])!;
    const first = resolve();
    expect(first.variant).toBe("large");
    expect(resolve().key).toBe(first.key);
    owner.manifest.version = "1.1.0";
    const second = resolve();
    expect(second.key).not.toBe(first.key);
    owner.manifest.permissions = [];
    expect(resolve().key).not.toBe(second.key);
  });

  it("保留内置布局，跳过无入口、原生渲染和不支持的接口版本", () => {
    const invalid: Partial<WorkspaceLayoutContribution>[] = [
      { layoutId: "builtin.mechanical-reel" }, { rendering: "native" },
      { entry: undefined }, { entry: "" }, { apiVersion: 2 },
    ];
    for (const overrides of invalid) {
      const p = plugin("demo", overrides);
      expect(resolveSandboxLayout(p.themes[0], [p], ["demo"])).toBeNull();
    }
  });

  it("进入、退出和更换沙箱时跳过经典重排，插件失效后仍保留原卡片", () => {
    const regular: LoadedTheme = { id: "regular", name: "默认", tokens: {}, css: "" };
    const builtin = plugin("builtin", { layoutId: "builtin.mechanical-reel" }).themes[0];
    const sandbox = plugin().themes[0];
    const other = plugin("other", { layoutId: "other.layout" }).themes[0];
    expect(isWorkspaceTransition(regular, sandbox)).toBe(true);
    expect(isWorkspaceTransition(sandbox, regular)).toBe(true);
    expect(isWorkspaceTransition(sandbox, other)).toBe(true);
    expect(isWorkspaceTransition(builtin, sandbox)).toBe(true);
    expect(isWorkspaceTransition(sandbox, resolveActiveTheme(resolveAvailableThemes([], []), sandbox.id))).toBe(true);
    expect(isWorkspaceTransition(regular, builtin)).toBe(false);
    expect(isWorkspaceTransition(builtin, regular)).toBe(false);
  });
});

function gate() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

describe("工作区独立配置", () => {
  it("按提交次序保存，首次写入完成前不提前更新内存，重新挂载等待整个队列", async () => {
    const entered = gate();
    const finish = gate();
    let disk: Record<string, unknown> = { previous: 1 };
    vi.mocked(readWorkspaceLayoutConfig).mockImplementation(async () => disk);
    vi.mocked(saveWorkspaceLayoutConfig).mockImplementation(async (_plugin, _layout, value) => {
      entered.release();
      await finish.wait;
      disk = value;
    });
    const store = await openWorkspaceStore(layout);
    const first = store.set("active", 2);
    const second = store.set("pins", ["item"]);
    const reopened = openWorkspaceStore({ ...layout, key: "changed" });
    await entered.wait;
    try {
      expect(saveWorkspaceLayoutConfig).toHaveBeenCalledTimes(1);
      expect(readWorkspaceLayoutConfig).toHaveBeenCalledTimes(1);
      expect(store.get()).toEqual({ previous: 1 });
      await openWorkspaceStore({ ...layout, pluginId: "other" });
      expect(readWorkspaceLayoutConfig).toHaveBeenLastCalledWith("other", "demo.layout");
    } finally {
      finish.release();
    }
    await Promise.all([first, second]);
    expect(saveWorkspaceLayoutConfig).toHaveBeenNthCalledWith(
      1, "demo", "demo.layout", { previous: 1, active: 2 },
    );
    expect(saveWorkspaceLayoutConfig).toHaveBeenNthCalledWith(
      2, "demo", "demo.layout", { previous: 1, active: 2, pins: ["item"] },
    );
    expect((await reopened).get()).toEqual({ previous: 1, active: 2, pins: ["item"] });
  });

  it("失败不污染已提交状态，后续排队保存仍可完成", async () => {
    vi.mocked(readWorkspaceLayoutConfig).mockResolvedValue({ active: 3 });
    vi.mocked(saveWorkspaceLayoutConfig).mockRejectedValueOnce(new Error("写入失败"));
    const store = await openWorkspaceStore(layout);
    const failed = store.set("active", 5);
    const pending = store.set("dock", false);
    await expect(failed).rejects.toThrow("写入失败");
    await expect(pending).resolves.toEqual({ ok: true });
    expect(store.get()).toEqual({ active: 3, dock: false });
  });

  it("读取失败、格式异常及非法键值不会覆盖原配置", async () => {
    vi.mocked(readWorkspaceLayoutConfig).mockRejectedValueOnce(new Error("读取失败"));
    await expect(openWorkspaceStore(layout)).rejects.toThrow("读取失败");
    vi.mocked(readWorkspaceLayoutConfig).mockResolvedValueOnce([] as unknown as Record<string, unknown>);
    await expect(openWorkspaceStore(layout)).rejects.toThrow("布局配置格式错误");
    const store = await openWorkspaceStore(layout);
    for (const key of ["", "a/b", "a".repeat(81), 1]) {
      await expect(store.set(key, true)).rejects.toThrow("布局配置键值无效");
    }
    await expect(store.set("key", undefined)).rejects.toThrow("布局配置键值无效");
    expect(saveWorkspaceLayoutConfig).not.toHaveBeenCalled();
  });
});

function container(): CardInstance {
  return {
    id: "card", kind: "container", title: "常用", hidden: false,
    items: [
      { id: "tool", type: "tool", title: "画板", createdAt: "", updatedAt: "",
        toolConfig: { subtype: "exe", path: "D:\\示例\\画板.exe", workingDir: "D:\\示例" } },
      { id: "folder", type: "folder", title: "归档", createdAt: "", updatedAt: "", targetPath: "D:\\归档" },
    ],
    desktopLayout: { xPct: 0, yPct: 0, width: 200, height: 200 }, pinnedInDrawer: false, drawerOrder: 0,
  };
}

async function bridge(permissions: string[] = []) {
  const cards = [container()];
  const report = vi.fn(() => 1);
  const host = createWorkspaceBridge({ ...layout, permissions }, await openWorkspaceStore(layout), () => cards, report);
  const rpc = (method: string, params: Record<string, unknown> = {}) =>
    host.handleRpc({ reqId: "1", method, params });
  return { cards, report, rpc };
}

describe("工作区宿主桥", () => {
  const ids = { cardId: "card", itemId: "tool" };
  const launchPermissions = ["workspace.read", "shell.launch"];

  it("入口启动同时要求读取工作区与启动权限，不开放写卡片或保险箱能力", async () => {
    for (const permissions of [[], ["workspace.read"], ["shell.launch"]]) {
      const { rpc } = await bridge(permissions);
      expect((await rpc("shell.launch", ids)).error).toContain("未授权");
      expect((await rpc("workspace.write", ids)).error).toBeDefined();
      expect((await rpc("vault.read", ids)).error).toContain("禁止访问保险箱");
    }
    expect(launchTool).not.toHaveBeenCalled();
    expect(openFolderOrTerminal).not.toHaveBeenCalled();
  });

  it("按宿主当前记录启动文件和文件夹，撤销后不回退到传入的路径", async () => {
    const { rpc, cards } = await bridge(launchPermissions);
    expect((await rpc("shell.launch", ids)).result).toEqual({ ok: true });
    expect(launchTool).toHaveBeenCalledWith({ path: "D:\\示例\\画板.exe", workingDir: "D:\\示例" });
    await rpc("shell.launch", { cardId: "card", itemId: "folder" });
    expect(openFolderOrTerminal).toHaveBeenCalledWith("D:\\归档", false);
    cards[0].hidden = true;
    expect((await rpc("shell.launch", { ...ids, path: "D:\\替代.exe" })).error).toBeDefined();
    cards.length = 0;
    expect((await rpc("shell.launch", ids)).error).toBeDefined();
    expect((await rpc("shell.launch", { cardId: "card" })).error).toBeDefined();
    expect(launchTool).toHaveBeenCalledTimes(1);
    expect(openFolderOrTerminal).toHaveBeenCalledTimes(1);
  });

  it("拒绝附加命令、参数、工作目录、脚本和非本机路径，启动失败返回错误", async () => {
    const { rpc } = await bridge(launchPermissions);
    for (const params of [
      { ...ids, args: "--示例" }, { ...ids, command: "示例" }, { ...ids, workingDir: "C:\\其他" },
      { path: "D:\\示例.cmd" }, { path: "\\\\共享\\示例.exe" }, { path: "relative.exe" },
    ]) {
      expect((await rpc("shell.launch", params)).error).toBeDefined();
    }
    expect(launchTool).not.toHaveBeenCalled();
    vi.mocked(launchTool).mockRejectedValueOnce(new Error("应用不可用"));
    const failed = await rpc("shell.launch", ids);
    expect(failed.error).toBeDefined();
    expect(failed.result).toBeUndefined();
    expect(launchTool).toHaveBeenCalledTimes(1);
  });

  it("桌面快捷方式需单独授权，且只响应支持的读取目标", async () => {
    const params = { target: "desktop.shortcuts" };
    const denied = await bridge(launchPermissions);
    expect((await denied.rpc("fs.read", params)).error).toContain("未授权");
    const { rpc } = await bridge(["fs.read"]);
    expect((await rpc("fs.read", { target: "other" })).error).toBeDefined();
    expect(listDesktopShortcuts).not.toHaveBeenCalled();
    const shortcut = { name: "画板", path: "D:\\画板.lnk", kind: "file" };
    vi.mocked(listDesktopShortcuts).mockResolvedValue([{ ...shortcut, scope: "user", modifiedAtMs: 1 }]);
    vi.mocked(resolveShortcutIconSrc).mockReturnValue("示例图标");
    expect((await rpc("fs.read", params)).result).toStrictEqual([{ ...shortcut, iconSrc: "示例图标" }]);
  });

  it("桌面变更仅投影读取白名单和重命名路径，区分空桌面与刷新通知", () => {
    const item = { name: "画板", path: "D:\\画板.lnk", kind: "app" };
    const rename = { oldPath: "D:\\临时.lnk", newPath: item.path, extra: "不应透传" };
    vi.mocked(resolveShortcutIconSrc).mockReturnValue("示例图标");
    expect(workspaceDesktopChange({
      shortcuts: [{ ...item, scope: "user", iconCacheKey: "缓存.png", sizeBytes: 200 }],
      renames: [rename],
    })).toStrictEqual({
      shortcuts: [{ ...item, iconSrc: "示例图标" }],
      renames: [{ oldPath: rename.oldPath, newPath: item.path }],
    });
    expect(workspaceDesktopChange({ shortcuts: [], renames: [] })).toStrictEqual({ shortcuts: [], renames: [] });
    expect(workspaceDesktopChange({ count: 0 })).toStrictEqual({});
  });

  it("无需系统权限可报告命中和保存布局，写入失败时仍读取最后成功的值", async () => {
    const { rpc, report } = await bridge();
    const shapes = [{ kind: "rect", x: 1, y: 1, width: 30, height: 30 }];
    expect((await rpc("hitRegion.setShapes", { shapes })).result).toEqual({ ok: true, count: 1 });
    expect(report).toHaveBeenCalledWith(shapes);
    expect((await rpc("storage.set", { key: "active", value: 2 })).result).toEqual({ ok: true });
    vi.mocked(saveWorkspaceLayoutConfig).mockRejectedValueOnce(new Error("保存失败"));
    expect((await rpc("storage.set", { key: "active", value: 4 })).error).toBeDefined();
    expect((await rpc("storage.get", { key: "active" })).result).toBe(2);
    expect((await rpc("storage.get")).result).toEqual({ active: 2 });
    expect((await rpc("storage.get", { key: "toString" })).result).toBeNull();
  });
});
