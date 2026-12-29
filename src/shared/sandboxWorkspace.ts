import {
  launchTool, listDesktopShortcuts, openFolderOrTerminal, readWorkspaceLayoutConfig,
  resolveShortcutIconSrc, saveWorkspaceLayoutConfig,
  type DesktopShortcut, type DesktopShortcutsChangedPayload, type LoadedPlugin, type LoadedTheme,
} from "./ipc";
import { PluginBridgeHost } from "./pluginBridge";
import type { CardInstance } from "./types";
import { resolveWorkspaceLaunch, validWorkspacePath } from "./workspaceEntries";

export interface SandboxLayout {
  key: string;
  pluginId: string;
  layoutId: string;
  entry: string;
  permissions: string[];
  variant?: string;
  options?: Record<string, unknown>;
}

// 主题合并时保留来源对象。不能用同名主题、同名布局或跨包引用获得其他插件的能力。
export function resolveSandboxLayout(
  theme: LoadedTheme, plugins: LoadedPlugin[], enabled: string[],
): SandboxLayout | null {
  const ref = theme.workspace?.layout;
  if (!ref?.layoutId || ref.layoutId.startsWith("builtin.")) return null;
  const owner = plugins.find(p => enabled.includes(p.manifest.id) && p.themes?.includes(theme));
  if (!owner) return null;
  const layout = owner.manifest.contributes.workspaceLayouts?.find(x => x.layoutId === ref.layoutId);
  if (layout?.rendering !== "sandbox" || layout.apiVersion !== 1 || !layout.entry) return null;
  const { id: pluginId, permissions, version } = owner.manifest;
  return {
    key: JSON.stringify([pluginId, version, layout.layoutId, layout.entry, theme.id, permissions]),
    pluginId, layoutId: layout.layoutId, entry: layout.entry, permissions,
    options: ref.config, variant: ref.defaultVariant ?? layout.defaultVariant,
  };
}

// 沙箱只替换展示层，切入、切出以及插件失效均不应触发经典排版。
export function isWorkspaceTransition(prev: LoadedTheme, next: LoadedTheme) {
  return [prev, next].some(theme => {
    const id = theme.workspace?.layout?.layoutId;
    return !!id && !id.startsWith("builtin.");
  });
}

// 同一布局跨重挂载串行保存，切回时等上一笔原子写完成再读。
const writes = new Map<string, Promise<void>>();
const slot = (layout: SandboxLayout) => JSON.stringify([layout.pluginId, layout.layoutId]);
export async function openWorkspaceStore(layout: SandboxLayout) {
  const { pluginId, layoutId } = layout;
  const id = slot(layout);
  await writes.get(id)?.catch(() => undefined);
  let state = await readWorkspaceLayoutConfig(pluginId, layoutId);
  if (!state || typeof state !== "object" || Array.isArray(state)) throw new Error("布局配置格式错误");
  return {
    get: () => state,
    async set(key: unknown, value: unknown) {
      if (typeof key !== "string" || !/^[a-zA-Z0-9_-]{1,80}$/.test(key) || value === undefined) {
        throw new Error("布局配置键值无效");
      }
      const task = (writes.get(id) ?? Promise.resolve()).catch(() => undefined).then(async () => {
        const updated = { ...state, [key]: value };
        await saveWorkspaceLayoutConfig(pluginId, layoutId, updated);
        state = updated;
      });
      writes.set(id, task);
      try { await task; } finally { if (writes.get(id) === task) writes.delete(id); }
      return { ok: true };
    },
  };
}

export type WorkspaceStore = Awaited<ReturnType<typeof openWorkspaceStore>>;

// 主动读取与变更事件共用白名单，不向沙箱透传缓存键、来源、修改时间等额外属性。
function workspaceShortcut(item: DesktopShortcut) {
  return { name: item.name, path: item.path, kind: item.kind, iconSrc: resolveShortcutIconSrc(item) };
}

export function workspaceDesktopChange(payload: DesktopShortcutsChangedPayload | { count: number }) {
  // 整理器手动刷新只发 count。空对象表示需要重新读取，不能误报成桌面已清空。
  if (!payload || !("shortcuts" in payload) || !Array.isArray(payload.shortcuts)) return {};
  return {
    shortcuts: payload.shortcuts.map(workspaceShortcut),
    renames: Array.isArray(payload.renames)
      ? payload.renames.map(({ oldPath, newPath }) => ({ oldPath, newPath })) : [],
  };
}

export function createWorkspaceBridge(
  layout: SandboxLayout, store: WorkspaceStore, cards: () => CardInstance[],
  report: (raw: unknown) => number,
) {
  return new PluginBridgeHost(layout.pluginId, layout.permissions, {
    storageGet: async ({ key }) => {
      const data = store.get();
      if (key === undefined) return data;
      return typeof key === "string" && Object.hasOwn(data, key) ? data[key] : null;
    },
    storageSet: ({ key, value }) => store.set(key, value),
    hitRegionSetShapes: async ({ shapes }) => ({ ok: true, count: report(shapes) }),
    fsRead: async ({ target }) => {
      if (target !== "desktop.shortcuts") throw new Error("仅支持桌面快捷方式");
      return (await listDesktopShortcuts()).map(workspaceShortcut);
    },
    shellLaunch: async params => {
      // 只接受当前可见入口 ID 或用户维护的本机路径。拒绝命令、参数和工作目录注入。
      if (params.command != null || params.args != null || params.workingDir != null) {
        throw new Error("工作区不支持命令或启动参数");
      }
      let launch;
      if (params.cardId != null || params.itemId != null) {
        if (!layout.permissions.includes("workspace.read") ||
            typeof params.cardId !== "string" || typeof params.itemId !== "string") {
          throw new Error("未授权工作区入口");
        }
        launch = resolveWorkspaceLaunch(cards(), params.cardId, params.itemId);
        if (!launch) throw new Error("入口已移除或不可用");
      } else {
        if (!validWorkspacePath(params.path, params.openFolder === true)) {
          throw new Error("仅允许本机应用、文件和目录");
        }
        launch = { path: params.path, openFolder: params.openFolder === true };
      }
      try {
        if (launch.openFolder) await openFolderOrTerminal(launch.path, false);
        else await launchTool({ path: launch.path, workingDir: launch.workingDir });
      } catch {
        throw new Error("启动失败，请检查入口或文件权限");
      }
      return { ok: true };
    },
  });
}
