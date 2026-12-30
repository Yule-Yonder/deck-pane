import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  WORKSPACE_LAYOUT_RESTORED_EVENT,
  WORKSPACE_LAYOUT_RESTORED_KEY,
  captureCustomWorkspaceSnapshot,
  extractWorkspaceSummary,
  isCustomWorkspaceLayoutId,
  isCustomWorkspaceSnapshot,
  parseWorkspaceLayoutRestoredPayload,
  restoreCustomWorkspaceSnapshot,
  sanitizePreviewColor,
} from "../shared/customWorkspaceSnapshot";
import { readWorkspaceLayoutConfig, saveWorkspaceLayoutConfig } from "../shared/ipc";
import type { LayoutHistoryEntry } from "../shared/types";

vi.mock("../shared/ipc", () => ({
  readWorkspaceLayoutConfig: vi.fn(),
  saveWorkspaceLayoutConfig: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  window.localStorage.clear();
});

describe("customWorkspaceSnapshot", () => {
  it("准确识别非 builtin.* 自定义工作区 layoutId 与快照", () => {
    expect(isCustomWorkspaceLayoutId(undefined)).toBe(false);
    expect(isCustomWorkspaceLayoutId("")).toBe(false);
    expect(isCustomWorkspaceLayoutId("builtin.mechanical-reel")).toBe(false);
    expect(isCustomWorkspaceLayoutId("builtin.bento")).toBe(false);
    expect(isCustomWorkspaceLayoutId("custom.amber-orbit")).toBe(true);
    expect(isCustomWorkspaceLayoutId("vendor.desk-stage")).toBe(true);

    const base: LayoutHistoryEntry = {
      id: "lh-1",
      createdAt: "2026-12-30T00:00:00.000Z",
      updatedAt: "2026-12-30T00:00:00.000Z",
      reason: "manual_save",
      label: "手动保存快照",
      viewport: { width: 1920, height: 1080 },
      cards: [],
    };
    expect(isCustomWorkspaceSnapshot(base)).toBe(false);
    expect(isCustomWorkspaceSnapshot({ ...base, themeLayoutId: "builtin.mechanical-reel" })).toBe(false);
    expect(isCustomWorkspaceSnapshot({ ...base, themeLayoutId: "custom.amber-orbit" })).toBe(true);
    expect(
      isCustomWorkspaceSnapshot({
        ...base,
        workspaceLayout: { pluginId: "custom.demo", layoutId: "custom.demo" },
      }),
    ).toBe(true);
  });

  it("仅允许合法 CSS 颜色字面量", () => {
    expect(sanitizePreviewColor("#00695e")).toBe("#00695e");
    expect(sanitizePreviewColor("rgba(0, 105, 94, 0.22)")).toBe("rgba(0, 105, 94, 0.22)");
    expect(sanitizePreviewColor("url(javascript:alert(1))")).toBeUndefined();
    expect(sanitizePreviewColor("red;background:url(x)")).toBeUndefined();
  });

  it("通用提取嵌套或扁平工作区结构摘要，不泄露未知字段", () => {
    const summary = extractWorkspaceSummary(
      {
        ns: {
          secretToken: "should-not-appear",
          spaces: [
            { name: "应用与快捷方式", rows: [{ items: [{ path: "a" }, { path: "b" }] }] },
            { name: "桌面文件夹", rows: [{ items: [] }] },
            { name: "桌面文件", rows: [{ items: [{ path: "c" }] }] },
          ],
          pins: [{ path: "p1" }],
          preferences: { model: "dice", palette: "alpine", extra: "ignored" },
        },
      },
      { "--td-accent": "#00695e", "--td-card-bg": "rgba(233, 252, 246, 0.9)" },
    );

    expect(summary).toEqual({
      accentColor: "#00695e",
      surfaceColor: "rgba(233, 252, 246, 0.9)",
      sectionCount: 3,
      sectionNames: ["应用与快捷方式", "桌面文件夹", "桌面文件"],
      itemCount: 3,
      pinnedCount: 1,
      modeLabel: "dice",
      paletteId: "alpine",
    });
    expect(JSON.stringify(summary)).not.toContain("should-not-appear");
  });

  it("采集快照并在超限时仅保留 summary", async () => {
    const normal = { spaces: [{ name: "分区一", items: [{ id: 1 }] }], pins: [] };
    vi.mocked(readWorkspaceLayoutConfig).mockResolvedValueOnce(normal);
    const snap = await captureCustomWorkspaceSnapshot(
      { pluginId: "custom.demo", layoutId: "custom.demo" },
      { "--td-accent": "#0f766e" },
    );
    expect(snap?.pluginId).toBe("custom.demo");
    expect(snap?.config).toEqual(normal);
    expect(snap?.summary?.sectionCount).toBe(1);

    const huge = {
      spaces: [{ name: "大分区", items: [] }],
      blob: "x".repeat(600 * 1024),
    };
    vi.mocked(readWorkspaceLayoutConfig).mockResolvedValueOnce(huge);
    const hugeSnap = await captureCustomWorkspaceSnapshot(
      { pluginId: "custom.demo", layoutId: "custom.demo" },
      { "--td-accent": "#0f766e" },
    );
    expect(hugeSnap?.config).toBeUndefined();
    expect(hugeSnap?.summary?.sectionCount).toBe(1);
  });

  it("还原配置后写入跨窗口通知键并派发事件", async () => {
    const spy = vi.fn();
    window.addEventListener(WORKSPACE_LAYOUT_RESTORED_EVENT, spy);
    const ok = await restoreCustomWorkspaceSnapshot({
      pluginId: "custom.demo",
      layoutId: "custom.demo",
      config: { spaces: [] },
    });
    window.removeEventListener(WORKSPACE_LAYOUT_RESTORED_EVENT, spy);

    expect(ok).toBe(true);
    expect(saveWorkspaceLayoutConfig).toHaveBeenCalledWith(
      "custom.demo",
      "custom.demo",
      { spaces: [] },
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const parsed = parseWorkspaceLayoutRestoredPayload(
      window.localStorage.getItem(WORKSPACE_LAYOUT_RESTORED_KEY),
    );
    expect(parsed?.pluginId).toBe("custom.demo");
    expect(parsed?.layoutId).toBe("custom.demo");
  });
});
