// 桌面快捷方式图标地址解析：优先 tdicon 自定义协议，缺失时回退旧版内联 data URL
import { afterEach, describe, expect, it, vi } from "vitest";
import { resolveShortcutIconSrc } from "../shared/ipc";

describe("resolveShortcutIconSrc", () => {
  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it("有 iconCacheKey 时经 tdicon 协议生成地址", () => {
    const convert = vi.fn((filePath: string, protocol: string) => {
      return `${protocol}://localhost/${filePath}`;
    });
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {
      convertFileSrc: convert,
    };

    const src = resolveShortcutIconSrc({
      iconCacheKey: "a1b2c3d4e5f60718a1b2c3d4e5f60718.png",
      iconDataUrl: "data:image/png;base64,AAAA",
    });

    expect(src).toBe("tdicon://localhost/a1b2c3d4e5f60718a1b2c3d4e5f60718.png");
    expect(convert).toHaveBeenCalledWith(
      "a1b2c3d4e5f60718a1b2c3d4e5f60718.png",
      "tdicon",
    );
  });

  it("没有 Tauri 运行时（jsdom）时回退内联 data URL", () => {
    const src = resolveShortcutIconSrc({
      iconCacheKey: "a1b2c3d4e5f60718.png",
      iconDataUrl: "data:image/png;base64,AAAA",
    });
    expect(src).toBe("data:image/png;base64,AAAA");
  });

  it("只有缓存键且无法解析协议时返回 undefined 而不是抛出", () => {
    expect(resolveShortcutIconSrc({ iconCacheKey: "a1b2c3d4e5f60718.png" })).toBeUndefined();
  });

  it("缓存键为空串或缺失时使用内联图标", () => {
    expect(
      resolveShortcutIconSrc({ iconCacheKey: "   ", iconDataUrl: "data:image/png;base64,BBBB" }),
    ).toBe("data:image/png;base64,BBBB");
    expect(resolveShortcutIconSrc({ iconDataUrl: "data:image/png;base64,CCCC" })).toBe(
      "data:image/png;base64,CCCC",
    );
  });

  it("两者都缺省时返回 undefined", () => {
    expect(resolveShortcutIconSrc({})).toBeUndefined();
  });
});
