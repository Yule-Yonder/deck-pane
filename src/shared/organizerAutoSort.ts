// 桌面整理卡实时自动归类规则引擎（由原生桌面整理卡与琥珀等工作区布局共享）
import type { DesktopPathRename, DesktopShortcut } from "./ipc";
import type { OrganizerArea, OrganizerLayout } from "./organizerLayout";
import {
  MIN_HEIGHT,
  MIN_WIDTH,
  renameOrganizerLayoutPath,
  shortcutKey,
} from "./organizerLayout";

/** 规则匹配的桌面入口类型 */
export type OrganizerRuleKind = "any" | "app" | "image" | "file" | "folder";

/** 单条有序自动整理规则（匹配第一条即生效） */
export interface OrganizerAutoRule {
  kind: OrganizerRuleKind;
  keyword: string;
  areaId: string;
}

/** 实时新文件自动整理配置（随 OrganizerLayout 持久化，缺省兼容老版本） */
export interface OrganizerAutoSortConfig {
  enabled: boolean;
  /** 未命中任何规则时的兜底分区 ID（缺省可指向「临时空间」） */
  targetAreaId?: string;
  rules: OrganizerAutoRule[];
}

export const MAX_ORGANIZER_AUTO_RULES = 24;
export const TEMP_SPACE_AREA_NAME = "临时空间";

export const ORGANIZER_RULE_KIND_LABELS: Record<OrganizerRuleKind, string> = {
  any: "全部类型",
  app: "应用与快捷方式",
  image: "图片",
  file: "其他文件",
  folder: "文件夹",
};

const VALID_RULE_KINDS = new Set<OrganizerRuleKind>([
  "any",
  "app",
  "image",
  "file",
  "folder",
]);

/** 忽略下载中的临时碎片以及不允许自动启动/归类的危险后缀 */
const TRANSIENT_OR_UNSAFE_EXT_RE =
  /\.(tmp|part|crdownload|download|partial|url|scf|msi|hta|ws[cfh]|psm1|psd1|jse|vbe|sh|bash|pyw?|rb|pl|scr|pif|msp|cpl|reg|inf|application|appref-ms|jar|ps1|cmd|bat|vbs|js|com)$/i;

/** 判断路径是否为临时下载碎片或危险脚本（目录始终允许） */
export function isTransientOrUnsafeDesktopPath(
  path: string,
  isFolder: boolean,
): boolean {
  if (isFolder) return false;
  return TRANSIENT_OR_UNSAFE_EXT_RE.test(path.trim());
}

/** 识别桌面快捷方式的规则匹配类别 */
export function classifyRuleKind(
  item: Pick<DesktopShortcut, "kind" | "path">,
): Exclude<OrganizerRuleKind, "any"> {
  if (item.kind === "folder") return "folder";
  if (/\.(exe|lnk)$/i.test(item.path)) return "app";
  if (/\.(png|jpe?g|bmp|gif|webp|avif|tiff?)$/i.test(item.path)) return "image";
  return "file";
}

/** 容错解析自动整理规则配置（旧数据缺省时返回关闭态） */
export function readOrganizerAutoSort(
  value: unknown,
  validAreaIds?: ReadonlySet<string>,
): OrganizerAutoSortConfig | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return undefined;
  }
  const raw = value as Partial<OrganizerAutoSortConfig>;
  const hasArea = (id: unknown): id is string =>
    typeof id === "string" &&
    id.trim().length > 0 &&
    (!validAreaIds || validAreaIds.has(id));

  const rules: OrganizerAutoRule[] = [];
  if (Array.isArray(raw.rules)) {
    for (const rule of raw.rules) {
      if (rules.length >= MAX_ORGANIZER_AUTO_RULES) break;
      if (!rule || typeof rule !== "object") continue;
      const kind = rule.kind;
      if (!kind || !VALID_RULE_KINDS.has(kind)) continue;
      if (!hasArea(rule.areaId)) continue;
      const keyword =
        typeof rule.keyword === "string" ? rule.keyword.trim().slice(0, 60) : "";
      rules.push({ kind, keyword, areaId: rule.areaId });
    }
  }

  const targetAreaId = hasArea(raw.targetAreaId) ? raw.targetAreaId : undefined;
  return {
    enabled: raw.enabled === true,
    ...(targetAreaId ? { targetAreaId } : {}),
    rules,
  };
}

/** 按规则顺序匹配目标分区 ID，未命中则回退到兜底分区或同名「临时空间」 */
export function matchAutoSortTargetAreaId(
  item: Pick<DesktopShortcut, "name" | "path" | "kind">,
  config: OrganizerAutoSortConfig,
  areas: readonly OrganizerArea[],
): string | undefined {
  if (areas.length === 0) return undefined;
  const areaIds = new Set(areas.map((a) => a.id));
  const kind = classifyRuleKind(item);
  const leaf = item.path.split(/[\\/]/).pop() ?? item.path;
  const haystack = `${item.name} ${leaf}`.toLowerCase();

  for (const rule of config.rules) {
    if (!areaIds.has(rule.areaId)) continue;
    if (rule.kind !== "any" && rule.kind !== kind) continue;
    if (rule.keyword && !haystack.includes(rule.keyword.toLowerCase())) continue;
    return rule.areaId;
  }

  if (config.targetAreaId && areaIds.has(config.targetAreaId)) {
    return config.targetAreaId;
  }

  const tempArea = areas.find((a) => a.name === TEMP_SPACE_AREA_NAME);
  return tempArea?.id ?? areas[0]?.id;
}

/** 确保布局中存在「临时空间」分区，返回目标分区 ID 与更新后布局 */
export function ensureTempSpaceArea(
  layout: OrganizerLayout,
  width = 320,
): { layout: OrganizerLayout; areaId: string } {
  const existing = layout.areas.find((a) => a.name === TEMP_SPACE_AREA_NAME);
  if (existing) {
    return { layout, areaId: existing.id };
  }
  const bottomY = Math.max(0, ...layout.areas.map((a) => a.y + a.height + 8));
  const id = `temp-${Date.now().toString(36)}`;
  const area: OrganizerArea = {
    id,
    name: TEMP_SPACE_AREA_NAME,
    x: 0,
    y: bottomY,
    width: Math.max(MIN_WIDTH, width),
    height: MIN_HEIGHT,
    paths: [],
  };
  return {
    areaId: id,
    layout: {
      ...layout,
      areas: [...layout.areas, area],
      autoSort: {
        enabled: layout.autoSort?.enabled ?? false,
        targetAreaId: id,
        rules: layout.autoSort?.rules ?? [],
      },
    },
  };
}

/**
 * 同步桌面新文件变更到 OrganizerLayout：
 * 1. 先执行重命名路径迁移（含 sizes 与 automaticPaths）；
 * 2. 若开启 autoSort，则仅自动清理「曾被自动归类且已消失」的项，不误删手动项；
 * 3. 对运行期间新增且未被任何分区/未分区收录的桌面条目，按规则自动归入目标分区。
 */
export function routeNewDesktopShortcuts(
  layout: OrganizerLayout,
  previousPaths: readonly string[],
  nextItems: readonly DesktopShortcut[],
  renames: readonly DesktopPathRename[],
): { layout: OrganizerLayout; added: number; removed: number; changed: boolean } {
  let current = layout;
  let changed = false;

  // 1. 路径重命名迁移（包含 automaticPaths）
  if (renames.length > 0) {
    const autoSet = new Set((current.automaticPaths ?? []).map(shortcutKey));
    let autoChanged = false;
    for (const rename of renames) {
      if (!rename?.oldPath || !rename?.newPath) continue;
      const oldKey = shortcutKey(rename.oldPath);
      const newKey = shortcutKey(rename.newPath);
      const migrated = renameOrganizerLayoutPath(current, rename.oldPath, rename.newPath);
      if (migrated) {
        current = migrated;
        changed = true;
      }
      if (autoSet.delete(oldKey)) {
        autoSet.add(newKey);
        autoChanged = true;
      }
    }
    if (autoChanged) {
      current = { ...current, automaticPaths: [...autoSet] };
      changed = true;
    }
  }

  const config = current.autoSort;
  if (!config?.enabled || current.areas.length === 0) {
    return { layout: current, added: 0, removed: 0, changed };
  }

  const prevSet = new Set(previousPaths.map(shortcutKey));
  const nextByKey = new Map<string, DesktopShortcut>();
  for (const item of nextItems) {
    nextByKey.set(shortcutKey(item.path), item);
  }

  // 2. 自动清理「曾由自动整理归入且已从桌面消失」的条目
  const autoPaths = new Set((current.automaticPaths ?? []).map(shortcutKey));
  let removed = 0;
  let nextAreas = current.areas;
  if (autoPaths.size > 0) {
    const vanished = new Set<string>();
    for (const key of autoPaths) {
      if (!nextByKey.has(key)) {
        vanished.add(key);
      }
    }
    if (vanished.size > 0) {
      nextAreas = current.areas.map((area) => {
        const filtered = area.paths.filter((p) => {
          const k = shortcutKey(p);
          if (vanished.has(k)) {
            removed++;
            return false;
          }
          return true;
        });
        return filtered.length === area.paths.length ? area : { ...area, paths: filtered };
      });
      for (const key of vanished) {
        autoPaths.delete(key);
      }
      if (removed > 0) changed = true;
    }
  }

  // 3. 将运行期间新增且未被收录的桌面入口按规则归类
  const alreadyPlaced = new Set<string>();
  for (const area of nextAreas) {
    for (const p of area.paths) alreadyPlaced.add(shortcutKey(p));
  }
  for (const p of current.loose) alreadyPlaced.add(shortcutKey(p));

  let added = 0;
  const additionsByArea = new Map<string, string[]>();
  for (const [key, item] of nextByKey) {
    if (prevSet.has(key) || alreadyPlaced.has(key)) continue;
    if (item.kind === "url") continue;
    if (isTransientOrUnsafeDesktopPath(item.path, item.kind === "folder")) continue;
    const targetId = matchAutoSortTargetAreaId(item, config, nextAreas);
    if (!targetId) continue;
    const bucket = additionsByArea.get(targetId) ?? [];
    bucket.push(key);
    additionsByArea.set(targetId, bucket);
    autoPaths.add(key);
    alreadyPlaced.add(key);
    added++;
  }

  if (added > 0) {
    nextAreas = nextAreas.map((area) => {
      const extra = additionsByArea.get(area.id);
      if (!extra?.length) return area;
      return { ...area, paths: [...area.paths, ...extra] };
    });
    changed = true;
  }

  if (!changed) {
    return { layout: current, added: 0, removed: 0, changed: false };
  }

  return {
    layout: {
      ...current,
      areas: nextAreas,
      ...(autoPaths.size > 0 ? { automaticPaths: [...autoPaths] } : { automaticPaths: undefined }),
    },
    added,
    removed,
    changed: true,
  };
}
