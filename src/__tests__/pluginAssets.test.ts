// 插件资源取址与安全校验单元测试
import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({
  convertFileSrc: (path: string, protocol: string) =>
    `${protocol}://localhost/${path}`,
}));

import {
  buildAssetCandidates,
  builtinCloudAssetUrls,
  isSafeHttpUrl,
  isSafeRasterAssetPath,
  localPluginAssetUrl,
  pluginAssetUrls,
} from "../shared/pluginAssets";

describe("pluginAssets 资源取址与安全边界", () => {
  it("仅放行 icon.png 与 screenshots 下单层位图路径", () => {
    expect(isSafeRasterAssetPath("icon.png")).toBe("icon.png");
    expect(isSafeRasterAssetPath("/screenshots/card.PNG")).toBe(
      "screenshots/card.PNG",
    );
    expect(isSafeRasterAssetPath("screenshots/preview.webp")).toBe(
      "screenshots/preview.webp",
    );
    expect(isSafeRasterAssetPath("screenshots/evil.svg")).toBeNull();
    expect(isSafeRasterAssetPath("screenshots/sub/a.png")).toBeNull();
    expect(isSafeRasterAssetPath("screenshots/../secret.png")).toBeNull();
    expect(isSafeRasterAssetPath("manifest.json")).toBeNull();
    expect(isSafeRasterAssetPath("screenshots/.hidden.png")).toBeNull();
  });

  it("生成本地 tdplugin:// 地址并拒绝非法插件 ID", () => {
    expect(
      localPluginAssetUrl("custom.demo", "screenshots/card.png"),
    ).toBe("tdplugin://localhost/custom.demo/screenshots/card.png");
    expect(localPluginAssetUrl("../evil", "icon.png")).toBeNull();
    expect(localPluginAssetUrl("a/b", "icon.png")).toBeNull();
    expect(localPluginAssetUrl("custom.demo", "screenshots/evil.svg")).toBeNull();
  });

  it("候选地址按本地优先、jsDelivr、npmmirror 顺序排列并去重", () => {
    const urls = buildAssetCandidates({
      pluginId: "builtin.clipboard",
      localPath: "screenshots/card.png",
      packageName: "@deckpane/plugin-clipboard",
      version: "2.0.0",
      remotePath: "screenshots/card.png",
    });
    expect(urls).toEqual([
      "tdplugin://localhost/builtin.clipboard/screenshots/card.png",
      ...pluginAssetUrls(
        "@deckpane/plugin-clipboard",
        "2.0.0",
        "screenshots/card.png",
      ),
    ]);
  });

  it("内置插件云端地址按 GitHub Pages → jsDelivr 排序并拦截非法路径", () => {
    expect(
      builtinCloudAssetUrls("builtin-assets/builtin.todo/screenshots/1.webp"),
    ).toEqual([
      "https://lylyuanliang.github.io/deck-pane-plugins/builtin-assets/builtin.todo/screenshots/1.webp",
      "https://cdn.jsdelivr.net/gh/lylyuanliang/deck-pane-plugins@main/builtin-assets/builtin.todo/screenshots/1.webp",
    ]);
    expect(builtinCloudAssetUrls("../secret.png")).toEqual([]);
    expect(builtinCloudAssetUrls("https://evil.example/a.png")).toEqual([]);
  });

  it("外链仅放行 http/https 协议", () => {
    expect(isSafeHttpUrl("https://github.com/example/repo")).toBe(
      "https://github.com/example/repo",
    );
    expect(isSafeHttpUrl("http://example.com")).toBe("http://example.com/");
    expect(isSafeHttpUrl("javascript:alert(1)")).toBeNull();
    expect(isSafeHttpUrl("file:///C:/Windows")).toBeNull();
    expect(isSafeHttpUrl("")).toBeNull();
  });
});
