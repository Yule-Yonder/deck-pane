// 插件接管工作区（非 builtin.*）的通用快照采集、摘要提取与跨窗口恢复工具。
// 仅依赖宿主通用 pluginId + layoutId 配置接口，不耦合任何具体插件实现。
import {
  readWorkspaceLayoutConfig,
  saveWorkspaceLayoutConfig,
} from "./ipc";
import type {
  LayoutHistoryEntry,
  LayoutHistoryWorkspaceSnapshot,
  LayoutHistoryWorkspaceSummary,
} from "./types";

/** 跨窗口通知 SandboxWorkspaceStage 重载工作区配置的 localStorage 键 */
export const WORKSPACE_LAYOUT_RESTORED_KEY = "td_workspace_layout_restored_v1";
/** 同窗口通知事件名（与 storage 事件互补） */
export const WORKSPACE_LAYOUT_RESTORED_EVENT = "td-workspace-layout-restored";

/** 单个工作区配置快照写入 layout_history.json 的体积上限（字节） */
const MAX_WORKSPACE_SNAPSHOT_BYTES = 512 * 1024;
const MAX_SECTION_NAMES = 12;
const MAX_LABEL_LEN = 24;
const SECTION_ARRAY_KEYS = ["spaces", "sections", "groups", "pages"] as const;
const PIN_ARRAY_KEYS = ["pins", "dock"] as const;
const MODE_KEYS = ["model", "mode", "layout"] as const;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function clampLabel(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  return trimmed.slice(0, MAX_LABEL_LEN);
}

/** 仅允许标准 CSS 颜色字面量进入预览样式 */
export function sanitizePreviewColor(value: unknown): string | undefined {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 64) {
    return undefined;
  }
  if (/^#[0-9a-fA-F]{3,8}$/.test(trimmed)) {
    return trimmed;
  }
  if (/^(rgba?|hsla?)\([0-9.,\s/%deg+-]+\)$/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

/** 判断 layoutId 是否属于插件接管的自定义工作区 */
export function isCustomWorkspaceLayoutId(layoutId?: string): boolean {
  return Boolean(layoutId && !layoutId.startsWith("builtin."));
}

/** 判断一条布局历史记录是否属于插件接管的自定义工作区快照 */
export function isCustomWorkspaceSnapshot(entry: LayoutHistoryEntry): boolean {
  return Boolean(entry.workspaceLayout) || isCustomWorkspaceLayoutId(entry.themeLayoutId);
}

function countSectionItems(section: Record<string, unknown>): number {
  if (Array.isArray(section.items)) {
    return section.items.length;
  }
  if (Array.isArray(section.rows)) {
    let total = 0;
    for (const row of section.rows) {
      if (isPlainRecord(row) && Array.isArray(row.items)) {
        total += row.items.length;
      }
    }
    return total;
  }
  return 0;
}

function hasWorkspaceStructureKeys(record: Record<string, unknown>): boolean {
  return (
    SECTION_ARRAY_KEYS.some((key) => Array.isArray(record[key])) ||
    PIN_ARRAY_KEYS.some((key) => Array.isArray(record[key])) ||
    isPlainRecord(record.preferences)
  );
}

/**
 * 从任意工作区配置中提取非敏感结构摘要（仅计数与短标签），
 * 若根对象本身不含常见结构键，则检查其唯一/首个嵌套对象。
 */
export function extractWorkspaceSummary(
  config: Record<string, unknown> | undefined,
  themeTokens?: Record<string, string>,
): LayoutHistoryWorkspaceSummary {
  const summary: LayoutHistoryWorkspaceSummary = {};
  const accentColor = sanitizePreviewColor(themeTokens?.["--td-accent"]);
  const surfaceColor = sanitizePreviewColor(themeTokens?.["--td-card-bg"]);
  if (accentColor) {
    summary.accentColor = accentColor;
  }
  if (surfaceColor) {
    summary.surfaceColor = surfaceColor;
  }

  if (!config || !isPlainRecord(config)) {
    return summary;
  }

  let root: Record<string, unknown> = config;
  if (!hasWorkspaceStructureKeys(root)) {
    const nested = Object.values(root).find(
      (value): value is Record<string, unknown> =>
        isPlainRecord(value) && hasWorkspaceStructureKeys(value),
    );
    if (nested) {
      root = nested;
    }
  }

  for (const key of SECTION_ARRAY_KEYS) {
    const candidate = root[key];
    if (!Array.isArray(candidate)) {
      continue;
    }
    summary.sectionCount = candidate.length;
    const names: string[] = [];
    let totalItems = 0;
    for (const entry of candidate) {
      if (!isPlainRecord(entry)) {
        continue;
      }
      const label = clampLabel(entry.name) ?? clampLabel(entry.title);
      if (label && names.length < MAX_SECTION_NAMES) {
        names.push(label);
      }
      totalItems += countSectionItems(entry);
    }
    if (names.length > 0) {
      summary.sectionNames = names;
    }
    if (totalItems > 0 || candidate.length > 0) {
      summary.itemCount = totalItems;
    }
    break;
  }

  for (const key of PIN_ARRAY_KEYS) {
    const candidate = root[key];
    if (Array.isArray(candidate)) {
      summary.pinnedCount = candidate.length;
      break;
    }
  }

  const prefs = root.preferences;
  if (isPlainRecord(prefs)) {
    for (const key of MODE_KEYS) {
      const mode = clampLabel(prefs[key]);
      if (mode) {
        summary.modeLabel = mode;
        break;
      }
    }
    const paletteId = clampLabel(prefs.palette);
    if (paletteId) {
      summary.paletteId = paletteId;
    }
  }

  return summary;
}

/** 采集当前激活自定义工作区的通用配置与摘要快照 */
export async function captureCustomWorkspaceSnapshot(
  layout: { pluginId: string; layoutId: string } | null | undefined,
  themeTokens?: Record<string, string>,
): Promise<LayoutHistoryWorkspaceSnapshot | undefined> {
  if (!layout || !layout.pluginId || !isCustomWorkspaceLayoutId(layout.layoutId)) {
    return undefined;
  }
  let raw: Record<string, unknown> | undefined;
  try {
    const loaded = await readWorkspaceLayoutConfig(layout.pluginId, layout.layoutId);
    if (isPlainRecord(loaded)) {
      raw = loaded;
    }
  } catch {
    // 读取失败时仍记录插件/布局标识与主题配色摘要
  }

  const summary = extractWorkspaceSummary(raw, themeTokens);
  let clonedConfig: Record<string, unknown> | undefined;
  if (raw) {
    try {
      const serialized = JSON.stringify(raw);
      if (serialized.length <= MAX_WORKSPACE_SNAPSHOT_BYTES) {
        clonedConfig = JSON.parse(serialized) as Record<string, unknown>;
      }
    } catch {
      // 不可序列化或超限时仅保留 summary
    }
  }

  return {
    pluginId: layout.pluginId,
    layoutId: layout.layoutId,
    ...(clonedConfig ? { config: clonedConfig } : {}),
    ...(Object.keys(summary).length > 0 ? { summary } : {}),
  };
}

/** 解析跨窗口工作区恢复事件载荷 */
export function parseWorkspaceLayoutRestoredPayload(
  raw: string | null,
): { pluginId: string; layoutId: string; ts: number } | null {
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainRecord(parsed)) {
      return null;
    }
    if (
      typeof parsed.pluginId !== "string" ||
      typeof parsed.layoutId !== "string" ||
      !parsed.pluginId ||
      !parsed.layoutId
    ) {
      return null;
    }
    return {
      pluginId: parsed.pluginId,
      layoutId: parsed.layoutId,
      ts: typeof parsed.ts === "number" ? parsed.ts : Date.now(),
    };
  } catch {
    return null;
  }
}

/** 还原自定义工作区配置并广播跨窗口重载通知 */
export async function restoreCustomWorkspaceSnapshot(
  snapshot: LayoutHistoryWorkspaceSnapshot | undefined,
): Promise<boolean> {
  if (!snapshot || !snapshot.config || !snapshot.pluginId || !snapshot.layoutId) {
    return false;
  }
  await saveWorkspaceLayoutConfig(
    snapshot.pluginId,
    snapshot.layoutId,
    snapshot.config,
  );
  try {
    window.localStorage.setItem(
      WORKSPACE_LAYOUT_RESTORED_KEY,
      JSON.stringify({
        pluginId: snapshot.pluginId,
        layoutId: snapshot.layoutId,
        ts: Date.now(),
      }),
    );
    window.dispatchEvent(new Event(WORKSPACE_LAYOUT_RESTORED_EVENT));
  } catch {
    // localStorage 不可用时配置已落盘，下次重载生效
  }
  return true;
}
