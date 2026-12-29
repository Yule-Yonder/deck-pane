// 已安装插件卡片网格、分类折叠、本地详情与索引回退测试
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PluginInstalledList } from "../components/PluginInstalledList";
import type { LoadedPlugin } from "../shared/ipc";

const installedMocks = vi.hoisted(() => ({
  pluginMarketIndex: vi.fn(),
  pluginLocalDetail: vi.fn(),
  pluginMarketDetail: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string, protocol: string) =>
    `${protocol}://localhost/${path}`,
}));

vi.mock("../shared/ipc", async () => {
  const actual = await vi.importActual<Record<string, unknown>>("../shared/ipc");
  return {
    ...actual,
    pluginMarketIndex: installedMocks.pluginMarketIndex,
    pluginLocalDetail: installedMocks.pluginLocalDetail,
    pluginMarketDetail: installedMocks.pluginMarketDetail,
  };
});

function makePlugin(
  overrides: Partial<LoadedPlugin> & { id: string; name: string },
): LoadedPlugin {
  return {
    pluginDir: `/plugins/${overrides.id}`,
    source: overrides.source ?? "user",
    themes: overrides.themes ?? [],
    icon: overrides.icon,
    screenshots: overrides.screenshots,
    manifest: {
      apiVersion: "1.0",
      id: overrides.id,
      name: overrides.name,
      version: "1.0.0",
      permissions: [],
      contributes: {},
      ...(overrides.manifest ?? {}),
    },
  };
}

describe("PluginInstalledList 卡片网格与详情", () => {
  beforeEach(() => {
    installedMocks.pluginMarketIndex.mockResolvedValue({
      schemaVersion: 1,
      format: 1,
      source: "cache",
      fetchedAt: "2026-12-28T08:00:00.000Z",
      stale: false,
      index: {
        format: 1,
        tags: [{ id: "tools", title: { zh: "工具", en: "Tools" } }],
        plugins: [
          {
            name: "@deckpane/weather",
            pluginId: "custom.weather",
            title: { zh: "天气卡片" },
            description: { zh: "来自索引的简介" },
            tags: ["tools"],
            capabilities: ["card"],
            defaultVersion: "1.2.0",
            screenshots: ["screenshots/card.png"],
          },
        ],
      },
    });
    installedMocks.pluginLocalDetail.mockResolvedValue(
      "# 本地说明\n\n离线可读。",
    );
    installedMocks.pluginMarketDetail.mockResolvedValue(
      "# 远端说明\n\n回退可读。",
    );
  });

  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it("扩展插件默认展开为卡片网格，应用自带默认折叠且展开后含基础卡片网格", () => {
    const onToggle = vi.fn();
    const marketPlugin = makePlugin({
      id: "custom.weather",
      name: "天气卡片",
      source: "user",
      icon: "icon.png",
      screenshots: ["screenshots/local.png"],
    });
    const devPlugin = makePlugin({
      id: "dev.sample",
      name: "本地示例",
      source: "dev",
    });
    const builtinPlugin = makePlugin({
      id: "builtin.todo",
      name: "快捷待办清单",
      source: "builtin",
    });

    render(
      <PluginInstalledList
        plugins={[marketPlugin, devPlugin, builtinPlugin]}
        enabledPlugins={["custom.weather", "builtin.todo"]}
        onToggle={onToggle}
        onUninstall={vi.fn()}
      />,
    );

    const externalSection = screen.getByTestId("plugin-group-external");
    expect(within(externalSection).getByTestId("plugin-installed-grid")).toBeVisible();
    const weatherCard = within(externalSection).getByTestId("plugin-row-custom.weather");
    expect(weatherCard).toBeVisible();
    // 本地截图优先走 tdplugin:// 协议
    expect(within(weatherCard).getByTestId("plugin-card-cover-img")).toHaveAttribute(
      "src",
      "tdplugin://localhost/custom.weather/screenshots/local.png",
    );
    expect(within(externalSection).getByTestId("plugin-row-dev.sample")).toBeVisible();
    expect(within(externalSection).queryByTestId("plugin-row-builtin.todo")).toBeNull();

    // 应用自带默认折叠
    const toggleBtn = screen.getByTestId("plugin-group-builtin-toggle");
    expect(toggleBtn).toHaveAttribute("aria-expanded", "false");
    expect(toggleBtn).toHaveTextContent("应用自带");
    expect(screen.queryByTestId("plugin-row-builtin.todo")).toBeNull();
    expect(screen.queryByTestId("core-card-row-notes")).toBeNull();

    // 展开后可见内置插件与核心卡片紧凑网格（不含已废弃的 folder_mirror）
    fireEvent.click(toggleBtn);
    expect(toggleBtn).toHaveAttribute("aria-expanded", "true");
    const builtinSection = screen.getByTestId("plugin-group-builtin");
    expect(within(builtinSection).getByTestId("core-card-grid")).toBeVisible();
    expect(within(builtinSection).getByTestId("plugin-row-builtin.todo")).toBeVisible();
    expect(within(builtinSection).getByTestId("plugin-bundled-builtin.todo")).toHaveTextContent("随应用分发");
    expect(within(builtinSection).getByTestId("core-card-row-container")).toBeVisible();
    expect(within(builtinSection).getByTestId("core-card-row-notes")).toHaveTextContent("随笔速记");
    expect(within(builtinSection).getByTestId("core-card-row-vault")).toBeVisible();
    expect(within(builtinSection).queryByTestId("core-card-row-folder_mirror")).toBeNull();

    // 内置插件仍可切换启用状态且不会误开详情弹窗
    fireEvent.click(within(builtinSection).getByTestId("plugin-toggle-builtin.todo"));
    expect(onToggle).toHaveBeenCalledWith("builtin.todo");
    expect(screen.queryByTestId("plugin-detail-modal")).toBeNull();
  });

  it("本地缺少截图时自动回退市场索引缓存图与可更新徽标", async () => {
    const oldInstalled = makePlugin({
      id: "custom.weather",
      name: "天气卡片",
      source: "user",
    });

    render(
      <PluginInstalledList
        plugins={[oldInstalled]}
        enabledPlugins={["custom.weather"]}
        onToggle={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );

    const card = screen.getByTestId("plugin-row-custom.weather");
    const coverImg = await within(card).findByTestId("plugin-card-cover-img");
    expect(coverImg).toHaveAttribute(
      "src",
      "https://cdn.jsdelivr.net/npm/@deckpane/weather@1.2.0/screenshots/card.png",
    );
    expect(card).toHaveTextContent("可更新 v1.2.0");
    expect(card).toHaveTextContent("工具");
  });

  it("点击已安装卡片打开详情弹窗，优先读本地 DETAIL.md 并在缺失时回退远端", async () => {
    const plugin = makePlugin({
      id: "custom.weather",
      name: "天气卡片",
      source: "user",
    });
    installedMocks.pluginLocalDetail.mockRejectedValueOnce(
      new Error("E_NOT_FOUND"),
    );

    render(
      <PluginInstalledList
        plugins={[plugin]}
        enabledPlugins={["custom.weather"]}
        onToggle={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );

    await screen.findByText("可更新 v1.2.0");
    fireEvent.click(screen.getByRole("button", { name: "查看 天气卡片 详情" }));

    expect(await screen.findByTestId("plugin-detail-modal")).toBeInTheDocument();
    expect(installedMocks.pluginLocalDetail).toHaveBeenCalledWith(
      "custom.weather",
    );
    expect(await screen.findByTestId("plugin-detail-body")).toHaveTextContent(
      "回退可读",
    );
    expect(installedMocks.pluginMarketDetail).toHaveBeenCalledWith(
      "@deckpane/weather",
      "1.2.0",
    );
  });

  it("内置插件优先读取索引顶层 builtinAssets 云端图（GitHub Pages 主源）", async () => {
    installedMocks.pluginMarketIndex.mockResolvedValueOnce({
      schemaVersion: 1,
      format: 1,
      source: "cache",
      fetchedAt: "2026-12-28T08:00:00.000Z",
      stale: false,
      index: {
        format: 1,
        tags: [],
        plugins: [],
        builtinAssets: {
          "builtin.todo": {
            icon: "builtin-assets/builtin.todo/icon.png",
            screenshots: ["builtin-assets/builtin.todo/screenshots/1.webp"],
          },
        },
      },
    });
    const builtinTodo = makePlugin({
      id: "builtin.todo",
      name: "快捷待办清单",
      source: "builtin",
    });

    render(
      <PluginInstalledList
        plugins={[builtinTodo]}
        enabledPlugins={["builtin.todo"]}
        onToggle={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );

    fireEvent.click(screen.getByTestId("plugin-group-builtin-toggle"));
    const card = screen.getByTestId("plugin-row-builtin.todo");
    const coverImg = await within(card).findByTestId("plugin-card-cover-img");
    expect(coverImg).toHaveAttribute(
      "src",
      "https://lylyuanliang.github.io/deck-pane-plugins/builtin-assets/builtin.todo/screenshots/1.webp",
    );
  });

  it("无扩展插件时显示引导空态，同时应用自带仍可展开", () => {
    render(
      <PluginInstalledList
        plugins={[
          makePlugin({
            id: "builtin.mail",
            name: "邮箱聚合",
            source: "builtin",
          }),
        ]}
        enabledPlugins={["builtin.mail"]}
        onToggle={vi.fn()}
        onUninstall={vi.fn()}
      />,
    );

    expect(screen.getByTestId("plugin-group-external")).toHaveTextContent(
      "还没有安装扩展插件",
    );
    fireEvent.click(screen.getByTestId("plugin-group-builtin-toggle"));
    expect(screen.getByTestId("plugin-row-builtin.mail")).toBeVisible();
    expect(screen.getByTestId("core-card-row-notes")).toBeVisible();
  });
});
