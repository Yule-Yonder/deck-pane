import { describe, expect, it } from "vitest";
import type { DesktopShortcut } from "../shared/ipc";
import type { OrganizerLayout } from "../shared/organizerLayout";
import { readOrganizerLayout } from "../shared/organizerLayout";
import {
  ensureTempSpaceArea,
  isTransientOrUnsafeDesktopPath,
  matchAutoSortTargetAreaId,
  routeNewDesktopShortcuts,
  TEMP_SPACE_AREA_NAME,
} from "../shared/organizerAutoSort";

const shortcut = (name: string, path: string, kind: DesktopShortcut["kind"] = "file"): DesktopShortcut => ({
  name,
  path,
  kind,
  scope: "user",
});

function baseLayout(): OrganizerLayout {
  return {
    areas: [
      { id: "dev", name: "开发", x: 0, y: 0, width: 200, height: 120, paths: [] },
      { id: "temp", name: TEMP_SPACE_AREA_NAME, x: 0, y: 128, width: 200, height: 120, paths: [] },
    ],
    loose: [],
    autoSort: {
      enabled: true,
      targetAreaId: "temp",
      rules: [{ kind: "app", keyword: "code", areaId: "dev" }],
    },
  };
}

describe("桌面整理卡实时自动归类规则引擎", () => {
  it("旧版 OrganizerLayout 缺失 autoSort/automaticPaths 时保持兼容且不启用自动归类", () => {
    const old = readOrganizerLayout({
      areas: [{ id: "a", name: "常用", x: 0, y: 0, width: 200, height: 120, paths: ["C:\\a.lnk"] }],
      loose: [],
    });
    expect(old.autoSort).toBeUndefined();
    expect(old.automaticPaths).toBeUndefined();
    const res = routeNewDesktopShortcuts(old, [], [shortcut("B", "C:\\b.exe", "app")], []);
    expect(res.changed).toBe(false);
    expect(res.added).toBe(0);
  });

  it("忽略下载临时碎片与脚本，命中规则进目标区、未命中进临时空间", () => {
    expect(isTransientOrUnsafeDesktopPath("C:\\foo.crdownload", false)).toBe(true);
    expect(isTransientOrUnsafeDesktopPath("C:\\foo.tmp", false)).toBe(true);
    expect(isTransientOrUnsafeDesktopPath("C:\\foo.ps1", false)).toBe(true);
    expect(isTransientOrUnsafeDesktopPath("C:\\foo.tmp", true)).toBe(false);

    const layout = baseLayout();
    expect(matchAutoSortTargetAreaId(shortcut("VS Code", "C:\\VSCode.lnk", "app"), layout.autoSort!, layout.areas)).toBe("dev");
    expect(matchAutoSortTargetAreaId(shortcut("笔记", "C:\\note.txt", "file"), layout.autoSort!, layout.areas)).toBe("temp");

    const routed = routeNewDesktopShortcuts(
      layout,
      [],
      [
        shortcut("VS Code", "C:\\VSCode.lnk", "app"),
        shortcut("下载中", "C:\\dl.part", "file"),
        shortcut("草稿", "C:\\draft.txt", "file"),
      ],
      [],
    );
    expect(routed.added).toBe(2);
    expect(routed.layout.areas[0].paths).toEqual(["c:\\vscode.lnk"]);
    expect(routed.layout.areas[1].paths).toEqual(["c:\\draft.txt"]);
    expect(routed.layout.automaticPaths).toEqual(["c:\\vscode.lnk", "c:\\draft.txt"]);
  });

  it("仅自动清理自动归类后被删的项，重命名同步迁移 automaticPaths", () => {
    const layout: OrganizerLayout = {
      ...baseLayout(),
      areas: [
        { id: "dev", name: "开发", x: 0, y: 0, width: 200, height: 120, paths: ["c:\\manual.lnk", "c:\\auto.lnk"] },
        { id: "temp", name: TEMP_SPACE_AREA_NAME, x: 0, y: 128, width: 200, height: 120, paths: [] },
      ],
      automaticPaths: ["c:\\auto.lnk"],
    };
    const renamed = routeNewDesktopShortcuts(
      layout,
      ["c:\\manual.lnk", "c:\\auto.lnk"],
      [shortcut("手动", "C:\\manual.lnk", "app"), shortcut("新名", "C:\\auto2.lnk", "app")],
      [{ oldPath: "C:\\auto.lnk", newPath: "C:\\auto2.lnk" }],
    );
    expect(renamed.layout.automaticPaths).toEqual(["c:\\auto2.lnk"]);
    expect(renamed.layout.areas[0].paths).toEqual(["c:\\manual.lnk", "c:\\auto2.lnk"]);

    const deleted = routeNewDesktopShortcuts(
      renamed.layout,
      ["c:\\manual.lnk", "c:\\auto2.lnk"],
      [],
      [],
    );
    expect(deleted.removed).toBe(1);
    expect(deleted.layout.areas[0].paths).toEqual(["c:\\manual.lnk"]);
    expect(deleted.layout.automaticPaths).toBeUndefined();
  });

  it("ensureTempSpaceArea 幂等创建临时空间并设为兜底目标", () => {
    const empty: OrganizerLayout = { areas: [], loose: [] };
    const first = ensureTempSpaceArea(empty, 300);
    expect(first.layout.areas).toHaveLength(1);
    expect(first.layout.areas[0].name).toBe(TEMP_SPACE_AREA_NAME);
    expect(first.layout.autoSort?.targetAreaId).toBe(first.areaId);
    const second = ensureTempSpaceArea(first.layout, 300);
    expect(second.areaId).toBe(first.areaId);
    expect(second.layout.areas).toHaveLength(1);
  });
});
