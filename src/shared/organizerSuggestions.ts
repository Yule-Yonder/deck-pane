import type { DesktopShortcut } from "./ipc";
import { classifyFileByExtension, extractExtension } from "./metroTileStyle";
import { placeGroups, projectShortcuts, shortcutKey } from "./organizerLayout";
import type { OrganizerLayout } from "./organizerLayout";

// 只读名称和扩展名，不执行快捷方式，也不读取文档内容。
const rules: [string, RegExp][] = [
  [
    "开发工具",
    /visual studio|vs ?code|intellij|pycharm|webstorm|jetbrains|cursor|android studio|eclipse|git(hub|lab)?\b|docker|postman|terminal|powershell|node\.js|navicat|datagrip|sublime|开发|编程|终端/i,
  ],
  [
    "办公协作",
    /office|word\b|excel|powerpoint|outlook|notion|obsidian|wps|teams\b|slack|zoom\b|wechat|\bqq\b|飞书|微信|钉钉|会议|邮件|文档|办公|日历/i,
  ],
  [
    "设计创作",
    /figma|photoshop|illustrator|lightroom|blender|sketch|premiere|after effects|autocad|剪映|设计|绘图/i,
  ],
  ["浏览网页", /chrome|firefox|edge\b|brave|opera\b|浏览器/i],
  [
    "影音娱乐",
    /steam|epic games|spotify|music|vlc\b|potplayer|bilibili|音乐|视频|游戏|影音|播放器|影院/i,
  ],
  [
    "系统工具",
    /7-?zip|winrar|everything|powertoys|控制面板|计算器|任务管理器|回收站|系统|设置|压缩/i,
  ],
];

export function suggestCategory(item: DesktopShortcut) {
  if (item.kind === "folder") return "文件夹";
  if (item.kind === "file") {
    const { categoryLabel } = classifyFileByExtension(extractExtension(item.path));
    if (["PDF", "文档", "表格", "演示", "文本"].includes(categoryLabel)) return "办公文档";
    if (categoryLabel === "媒体") return "图片与影音";
    if (categoryLabel === "归档") return "压缩归档";
    if (categoryLabel === "代码") return "开发工具";
    return "其他文件";
  }
  if (item.kind === "url") return "网页捷径";
  return rules.find(([, test]) => test.test(item.name))?.[0] ?? "其他应用";
}

export interface Suggestion {
  name: string;
  items: DesktopShortcut[];
}

export function suggestGroups(
  layout: OrganizerLayout,
  items: DesktopShortcut[],
  includeDefaults: boolean,
) {
  const groups = projectShortcuts(layout, items);
  const byName = new Map<string, DesktopShortcut[]>();
  for (const [id, entries] of groups) {
    if (id && !(includeDefaults && id.startsWith("default-"))) continue;
    for (const item of entries) {
      const name = suggestCategory(item);
      const bucket = byName.get(name) ?? [];
      bucket.push(item);
      byName.set(name, bucket);
    }
  }
  return [...byName].map(([name, items]) => ({ name, items }));
}

export function applySuggestions(
  layout: OrganizerLayout,
  selected: Suggestion[],
  width: number,
  tileHeight: number,
): OrganizerLayout {
  if (!selected.length) return layout;
  const moved = new Set(
    selected.flatMap((group) => group.items.map((item) => shortcutKey(item.path))),
  );
  const areas = layout.areas.flatMap((area) => {
    if (!area.id.startsWith("default-") || !area.paths.some((path) => moved.has(path)))
      return [area];
    const paths = area.paths.filter((path) => !moved.has(path));
    // 只移除未编辑且已经完全转移的默认区，保留失联文件的归属。
    return !paths.length && area.seeded && !area.wallpaper ? [] : [{ ...area, paths }];
  });
  const names = new Set(areas.map((a) => a.name));
  const additions = selected.map((group) => {
    let name = group.name;
    for (let n = 2; names.has(name); n++) name = group.name + " " + n;
    names.add(name);
    return {
      id: crypto.randomUUID(),
      name,
      paths: group.items.map((item) => shortcutKey(item.path)),
    };
  });
  const top = Math.max(0, ...areas.map((a) => a.y + a.height + 8));
  return {
    ...layout,
    areas: [...areas, ...placeGroups(additions, width, tileHeight, top)],
    loose: layout.loose.filter((path) => !moved.has(path)),
  };
}
