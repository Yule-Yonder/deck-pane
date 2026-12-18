// 主题引擎：颜色拆分、表面令牌归一、全局透明度与对比度兜底
import { describe, expect, it } from "vitest";
import {
  ALPHA_CONTRAST_THRESHOLD,
  BUILTIN_FALLBACK_THEMES,
  DEFAULT_FONT_MONO_STACK,
  MAX_CAPSULE_FONT_SCALE,
  MAX_FONT_SCALE,
  MIN_CAPSULE_FONT_SCALE,
  MIN_FONT_SCALE,
  SYSTEM_DEFAULT_FONT_STACK,
  applyThemeTokens,
  buildRuntimeFontTokens,
  clampCapsuleFontScale,
  clampCardOpacity,
  clampFontScale,
  clampTileFontScale,
  getAppliedFontFamily,
  getAppliedFontScale,
  normalizeSurfaceTokens,
  recommendedSizeForCardVariant,
  resolveCardPresentation,
  resolveEffectiveAmbientClock,
  resolveEffectiveDesktopChrome,
  resolveFontFamilyStack,
  resolveNewCardSizeForTheme,
  resolveThemeAppearance,
  resolveThemeDefaultOpacity,
  sanitizeFontFamilyName,
  sanitizeThemeCss,
  splitColorToken,
  supportsCompactCardVariant,
  surfaceTokensForPlugin,
} from "../shared/themeEngine";

describe("splitColorToken", () => {
  it("拆解 rgba 与 rgb 空格语法", () => {
    expect(splitColorToken("rgba(34, 40, 52, 0.72)")).toEqual({
      rgb: "34 40 52",
      alpha: "0.72",
    });
    expect(splitColorToken("rgb(255 255 255 / 0.56)")).toEqual({
      rgb: "255 255 255",
      alpha: "0.56",
    });
    expect(splitColorToken("rgb(10, 20, 30)")).toEqual({
      rgb: "10 20 30",
      alpha: "1",
    });
  });

  it("拆解 hex（含 3 位与 8 位）", () => {
    expect(splitColorToken("#fff")).toEqual({ rgb: "255 255 255", alpha: "1" });
    expect(splitColorToken("#0f172a")).toEqual({
      rgb: "15 23 42",
      alpha: "1",
    });
    const withAlpha = splitColorToken("#0f172a80");
    expect(withAlpha.rgb).toBe("15 23 42");
    expect(Number(withAlpha.alpha)).toBeCloseTo(0.502, 2);
  });

  it("无法识别时回退不透明白色，保证卡片可见", () => {
    expect(splitColorToken("")).toEqual({ rgb: "255 255 255", alpha: "1" });
    expect(splitColorToken("currentColor")).toEqual({
      rgb: "255 255 255",
      alpha: "1",
    });
  });
});

describe("normalizeSurfaceTokens", () => {
  it("从旧式 rgba 令牌补出 rgb 与 base-alpha，并保留原令牌", () => {
    const normalized = normalizeSurfaceTokens({
      "--td-card-bg": "rgba(255, 255, 255, 0.66)",
      "--td-item-bg": "rgba(255, 255, 255, 0.56)",
      "--td-card-border": "rgba(255, 255, 255, 0.78)",
    });
    expect(normalized["--td-card-rgb"]).toBe("255 255 255");
    expect(normalized["--td-card-base-alpha"]).toBe("0.66");
    expect(normalized["--td-item-base-alpha"]).toBe("0.56");
    expect(normalized["--td-border-base-alpha"]).toBe("0.78");
    expect(normalized["--td-card-bg"]).toBe("rgba(255, 255, 255, 0.66)");
  });

  it("新式主题显式提供 rgb 与 alpha 时不被覆盖", () => {
    const normalized = normalizeSurfaceTokens({
      "--td-card-bg": "rgba(0, 0, 0, 0.9)",
      "--td-card-rgb": "10 10 10",
      "--td-card-base-alpha": "0.5",
    });
    expect(normalized["--td-card-rgb"]).toBe("10 10 10");
    expect(normalized["--td-card-base-alpha"]).toBe("0.5");
  });
});

describe("clampCardOpacity", () => {
  it("夹到 0.30 ~ 1，非法值回退 0.66", () => {
    expect(clampCardOpacity(0.1)).toBe(0.3);
    expect(clampCardOpacity(2)).toBe(1);
    expect(clampCardOpacity(0.6)).toBe(0.6);
    expect(clampCardOpacity(undefined)).toBe(0.66);
    expect(clampCardOpacity("abc")).toBe(0.66);
  });
});

describe("surfaceTokensForPlugin（插件沙箱表层折算）", () => {
  const RAW = {
    "--td-card-rgb": "13 24 42",
    "--td-card-base-alpha": "0.78",
    "--td-item-rgb": "30 52 82",
    "--td-item-base-alpha": "0.46",
    "--td-border-rgb": "94 234 212",
    "--td-border-base-alpha": "0.24",
  };

  it("alpha 未提供时返回空对象（保持原始令牌直推的旧行为）", () => {
    expect(surfaceTokensForPlugin(RAW)).toEqual({});
    expect(surfaceTokensForPlugin(RAW, undefined)).toEqual({});
  });

  it("按全局透明度折算表层令牌，与 applyThemeTokens 的宿主值同源同值", () => {
    const scaled = surfaceTokensForPlugin(RAW, 0.3);
    // 卡片面 = rgb(cardRgb / 0.3)；条目 = 基准 0.46 × detailScale(0.3/0.78→0.45 下限) = 0.207
    expect(scaled["--td-card-bg"]).toBe("rgb(13 24 42 / 0.3)");
    expect(scaled["--td-alpha"]).toBe("0.3");
    expect(scaled["--td-detail-scale"]).toBe("0.45");
    expect(scaled["--td-item-bg"]).toBe("rgb(30 52 82 / 0.207)");
    // 边框：alpha < 0.99 时按 0.24 × 0.45 = 0.108，夹到下限 0.12
    expect(scaled["--td-card-border"]).toBe("rgb(94 234 212 / 0.12)");
    // 除这五个派生令牌外不带任何其他键
    expect(Object.keys(scaled).sort()).toEqual([
      "--td-alpha",
      "--td-card-bg",
      "--td-card-border",
      "--td-detail-scale",
      "--td-item-bg",
    ]);
  });

  it("非法 alpha 走 clampCardOpacity 兜底（非法回退 0.66）", () => {
    const scaled = surfaceTokensForPlugin(RAW, Number("abc"));
    expect(scaled["--td-alpha"]).toBe("0.66");
  });
});

describe("resolveThemeDefaultOpacity", () => {
  it("提取内置两套主题各自对应的默认透明度", () => {
    const byId = new Map(BUILTIN_FALLBACK_THEMES.map((t) => [t.id, t]));
    expect(BUILTIN_FALLBACK_THEMES.map((t) => t.id)).toEqual([
      "adaptive-clear",
      "minimal-frameless",
    ]);
    expect(resolveThemeDefaultOpacity(byId.get("adaptive-clear")!)).toBe(0.34);
    expect(resolveThemeDefaultOpacity(byId.get("minimal-frameless")!)).toBe(0.84);
  });

  it("内置两套主题均完整提供头像令牌与语义色令牌", () => {
    const required = [
      "--td-avatar-1",
      "--td-avatar-2",
      "--td-avatar-3",
      "--td-avatar-4",
      "--td-avatar-5",
      "--td-avatar-6",
      "--td-danger",
      "--td-success",
    ];
    for (const theme of BUILTIN_FALLBACK_THEMES) {
      for (const token of required) {
        expect(theme.tokens[token], `${theme.id} 缺少 ${token}`).toBeTruthy();
      }
    }
  });
});

describe("applyThemeTokens", () => {
  it("写入 rgb/alpha 与实效 --td-card-bg（100% 即实心 1）", () => {
    applyThemeTokens(
      document,
      { "--td-card-bg": "rgba(34, 40, 52, 0.72)" },
      "",
      { alpha: 0.8 },
    );
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--td-card-rgb")).toBe("34 40 52");
    expect(style.getPropertyValue("--td-card-base-alpha")).toBe("0.72");
    expect(style.getPropertyValue("--td-alpha")).toBe("0.8");
    expect(style.getPropertyValue("--td-card-bg")).toBe("rgb(34 40 52 / 0.8)");
    expect(document.documentElement.dataset.tdAlphaContrast).toBe("0");

    // 100% 应产生真正实心的 alpha=1 背景
    applyThemeTokens(
      document,
      { "--td-card-bg": "rgba(255, 255, 255, 0.66)" },
      "",
      { alpha: 1 },
    );
    expect(style.getPropertyValue("--td-card-bg")).toBe("rgb(255 255 255 / 1)");
  });

  it("低于对比度阈值时标记 data-td-alpha-contrast", () => {
    applyThemeTokens(document, {}, "", {
      alpha: ALPHA_CONTRAST_THRESHOLD - 0.1,
    });
    expect(document.documentElement.dataset.tdAlphaContrast).toBe("1");
  });
});

describe("全局字体设置", () => {
  it("clampFontScale 按 0.05 步进钳到 0.85 ~ 1.30，非法值回退 1", () => {
    expect(clampFontScale(1)).toBe(1);
    expect(clampFontScale(0.1)).toBe(MIN_FONT_SCALE);
    expect(clampFontScale(9)).toBe(MAX_FONT_SCALE);
    expect(clampFontScale("abc")).toBe(1);
    expect(clampFontScale(Number.NaN)).toBe(1);
    expect(clampFontScale(undefined)).toBe(1);
    // 1.2349 → 按步进取整后钳位
    expect(clampFontScale(1.2349)).toBe(1.25);
    expect(clampFontScale(0.868)).toBe(0.85);
  });

  it("clampCapsuleFontScale 封顶在 0.95 ~ 1.08", () => {
    expect(clampCapsuleFontScale(1.3)).toBe(MAX_CAPSULE_FONT_SCALE);
    expect(clampCapsuleFontScale(0.85)).toBe(MIN_CAPSULE_FONT_SCALE);
    expect(clampCapsuleFontScale(1)).toBe(1);
  });

  it("clampTileFontScale 封顶在 0.92 ~ 1.12", () => {
    expect(clampTileFontScale(1.3)).toBe(1.12);
    expect(clampTileFontScale(0.85)).toBe(0.92);
    expect(clampTileFontScale(1)).toBe(1);
  });

  it("sanitizeFontFamilyName 剔除样式注入字符", () => {
    expect(sanitizeFontFamilyName("  Microsoft YaHei UI  ")).toBe(
      "Microsoft YaHei UI",
    );
    expect(sanitizeFontFamilyName("Arial; body{display:none}")).toBe(
      "Arial bodydisplaynone",
    );
    expect(sanitizeFontFamilyName('"x";}')).toBe("x");
    expect(sanitizeFontFamilyName(undefined)).toBe("");
    expect(sanitizeFontFamilyName(123)).toBe("");
    // 超过 96 字符的垃圾串被截断
    expect(sanitizeFontFamilyName("F".repeat(200)).length).toBe(96);
  });

  it("resolveFontFamilyStack 默认回退系统栈，指定字体时前置并保留回退", () => {
    expect(resolveFontFamilyStack()).toBe(SYSTEM_DEFAULT_FONT_STACK);
    expect(resolveFontFamilyStack("")).toBe(SYSTEM_DEFAULT_FONT_STACK);
    const stack = resolveFontFamilyStack("Cascadia Mono");
    expect(stack.startsWith('"Cascadia Mono", ')).toBe(true);
    expect(stack.endsWith(SYSTEM_DEFAULT_FONT_STACK)).toBe(true);
  });

  it("buildRuntimeFontTokens 下发给沙箱插件的三个字体令牌", () => {
    expect(buildRuntimeFontTokens("Segoe UI", 1.15)).toEqual({
      "--td-font-family": resolveFontFamilyStack("Segoe UI"),
      "--td-font-scale": "1.15",
      "--td-font-mono": DEFAULT_FONT_MONO_STACK,
    });
  });

  it("applyThemeTokens 写入字体令牌并广播当前缩放", () => {
    applyThemeTokens(document, {}, "", {
      fontFamily: "Microsoft YaHei UI",
      fontScale: 1.15,
    });
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--td-font-family")).toBe(
      resolveFontFamilyStack("Microsoft YaHei UI"),
    );
    expect(style.getPropertyValue("--td-font-scale")).toBe("1.15");
    // 胶囊独立封顶：1.15 被压到 1.08
    expect(style.getPropertyValue("--td-capsule-font-scale")).toBe("1.08");
    expect(style.getPropertyValue("--td-font-mono")).toBe(
      DEFAULT_FONT_MONO_STACK,
    );
    expect(getAppliedFontScale()).toBe(1.15);
    expect(getAppliedFontFamily()).toBe(
      resolveFontFamilyStack("Microsoft YaHei UI"),
    );
  });

  it("applyThemeTokens 缺省字体设置时回退系统栈与 100%", () => {
    applyThemeTokens(document, {}, "");
    const style = document.documentElement.style;
    expect(style.getPropertyValue("--td-font-family")).toBe(
      SYSTEM_DEFAULT_FONT_STACK,
    );
    expect(style.getPropertyValue("--td-font-scale")).toBe("1");
    expect(getAppliedFontScale()).toBe(1);
  });
});

describe("Theme Pack v2 外观解析与 CSS 净化", () => {
  it("sanitizeThemeCss 禁用 backdrop-filter 但保留常规样式", () => {
    const css =
      ".x { backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(12px); color: red; }";
    const cleaned = sanitizeThemeCss(css);
    expect(cleaned).not.toContain("backdrop-filter");
    expect(cleaned).toContain("color: red;");
  });

  it("resolveThemeAppearance 为 v1 主题自动回退经典卡面与悬浮球", () => {
    const resolved = resolveThemeAppearance(BUILTIN_FALLBACK_THEMES[0]);
    expect(resolved.surface).toEqual({
      mode: "card",
      itemSurface: "pill",
      tileStyle: "badge",
      chromeVisibility: "always",
    });
    expect(resolved.chrome.kind).toBe("orb");
    expect(resolved.ambient).toEqual({
      clock: false,
      clockStyle: "regular",
      scrim: false,
    });
  });

  it("用户设置覆写优先于主题预设推荐值", () => {
    const theme = {
      id: "minimal-frameless",
      name: "无框",
      tokens: {},
      css: "",
      chrome: { kind: "bottom-dock" as const, orbId: "builtin.orb-halo" },
      ambient: { clock: true, clockStyle: "thin" as const, scrim: false },
    };
    expect(resolveEffectiveDesktopChrome("auto", theme)).toBe("bottom-dock");
    expect(resolveEffectiveDesktopChrome("orb", theme)).toBe("orb");
    expect(resolveEffectiveAmbientClock("auto", theme)).toBe(true);
    expect(resolveEffectiveAmbientClock("off", theme)).toBe(false);
  });

  it("applyThemeTokens 将 v2 语义挂钩写入 documentElement.dataset", () => {
    const appearance = resolveThemeAppearance({
      id: "frameless-test",
      name: "Frameless",
      tokens: { "--td-text-primary": "#ffffff" },
      css: "",
      surface: {
        mode: "frameless",
        itemSurface: "bare",
        tileStyle: "icon-only",
        chromeVisibility: "hover",
      },
      chrome: { kind: "bottom-dock" },
      ambient: { clock: true, clockStyle: "thin", scrim: false },
    });
    applyThemeTokens(document, { "--td-text-primary": "#ffffff" }, "", {
      appearance,
    });
    expect(document.documentElement.dataset.tdSurface).toBe("frameless");
    expect(document.documentElement.dataset.tdItemSurface).toBe("bare");
    expect(document.documentElement.dataset.tdTileStyle).toBe("icon-only");
    expect(document.documentElement.dataset.tdChromeVisibility).toBe("hover");
    expect(document.documentElement.style.getPropertyValue("--td-card-shadow")).toBe(
      "none",
    );
    expect(
      document.documentElement.style.getPropertyValue("--td-text-shadow"),
    ).toContain("rgba");
  });

  it("resolveCardPresentation 遵循主题联动默认态、单卡覆写与抽屉强制标准态回退", () => {
    const minimalTheme = BUILTIN_FALLBACK_THEMES.find(
      (t) => t.id === "minimal-frameless",
    )!;
    const appearance = resolveThemeAppearance(minimalTheme);
    expect(minimalTheme.tokens["--td-text-primary"]).toBe("#0f172a");
    expect(appearance.surface.mode).toBe("minimal");
    expect(appearance.surface.itemSurface).toBe("bare");
    expect(appearance.chrome.kind).toBe("orb");
    expect(appearance.ambient.clock).toBe(false);
    expect(appearance.workspace.splitMode).toBe("none");
    expect(appearance.placement).toEqual({
      strategy: "perimeter-spine",
      spineWidth: 368,
    });
    expect(
      resolveNewCardSizeForTheme(
        {
          kind: "plugin",
          pluginTypeId: "quick-commands",
          defaultSize: { width: 320, height: 280 },
        },
        appearance,
      ),
    ).toEqual({ width: 368, height: 48 });
    expect(resolveThemeAppearance(BUILTIN_FALLBACK_THEMES[0]).workspace.splitMode).toBe(
      "organizer-left",
    );
    expect(resolveThemeAppearance(BUILTIN_FALLBACK_THEMES[0]).placement.strategy).toBe(
      "flow-top-left",
    );

    const mailAuto = resolveCardPresentation(
      { kind: "plugin", pluginTypeId: "mail" },
      appearance,
      "desktop",
    );
    expect(mailAuto).toEqual({
      variant: "compact",
      shell: "shaped",
      hitShape: "rect",
      dragMode: "body",
      resizable: false,
    });

    // 单卡覆写 standard 时恢复完整标准形态
    const mailForcedStandard = resolveCardPresentation(
      { kind: "plugin", pluginTypeId: "mail", appearanceVariant: "standard" },
      appearance,
      "desktop",
    );
    expect(mailForcedStandard.variant).toBe("standard");
    expect(mailForcedStandard.shell).toBe("standard");

    // 边缘抽屉无条件回退标准矩形完整卡
    const mailDrawer = resolveCardPresentation(
      { kind: "plugin", pluginTypeId: "mail", appearanceVariant: "compact" },
      appearance,
      "drawer",
    );
    expect(mailDrawer).toEqual({
      variant: "standard",
      shell: "standard",
      hitShape: "rect",
      dragMode: "header",
      resizable: true,
    });

    expect(
      recommendedSizeForCardVariant(
        {
          kind: "plugin",
          pluginTypeId: "mail",
          desktopLayout: { xPct: 0, yPct: 0, width: 320, height: 48 },
        },
        "standard",
      ),
    ).toEqual({ width: 336, height: 336 });

    // 第三方主题扩展：通过 cardPresets[].defaultSize 覆写新建卡片与切回形态推荐尺寸
    const thirdPartyAppearance = resolveThemeAppearance({
      id: "third-party-ring",
      name: "Ring Theme",
      tokens: { "--td-text-primary": "#0f172a" },
      css: "",
      layoutPreset: { kind: "custom-ring" },
      workspace: { splitMode: "none" },
      placement: { strategy: "perimeter-spine", spineWidth: 432 },
      cardPresets: {
        "custom-widget": {
          variant: "compact",
          shell: "shaped",
          hitShape: "rect",
          dragMode: "body",
          resizable: false,
          defaultSize: { width: 208, height: 144 },
        },
      },
    });
    expect(
      resolveNewCardSizeForTheme(
        {
          kind: "plugin",
          pluginTypeId: "custom-widget",
          defaultSize: { width: 304, height: 240 },
        },
        thirdPartyAppearance,
      ),
    ).toEqual({ width: 208, height: 144 });
    expect(
      recommendedSizeForCardVariant(
        {
          kind: "plugin",
          pluginTypeId: "custom-widget",
          desktopLayout: { xPct: 0, yPct: 0, width: 304, height: 240 },
        },
        "compact",
        thirdPartyAppearance,
      ),
    ).toEqual({ width: 208, height: 144 });
  });
});

describe("卡片 compact 覆写按当前主题声明生效", () => {
  const compactResidue = {
    kind: "plugin" as const,
    pluginTypeId: "mail",
    appearanceVariant: "compact" as const,
  };

  it("经典主题不声明 compact 预设时忽略跨主题残留，邮箱恢复标准矩形", () => {
    const classic = resolveThemeAppearance({
      id: "classic-b",
      name: "风格 B · 经典",
      tokens: {},
      css: "",
    });
    expect(supportsCompactCardVariant(compactResidue, classic)).toBe(false);
    expect(resolveCardPresentation(compactResidue, classic).variant).toBe("standard");
    expect(resolveCardPresentation(compactResidue, classic).hitShape).toBe("rect");
    expect(
      recommendedSizeForCardVariant(
        { ...compactResidue, desktopLayout: { xPct: 0, yPct: 0, width: 368, height: 48 } },
        "compact",
        classic,
      ),
    ).toBeNull();
  });

  it("显式声明 compact 预设的主题仍支持紧凑形态", () => {
    const compactTheme = resolveThemeAppearance({
      id: "compact-theme",
      name: "Compact Theme",
      tokens: {},
      css: "",
      cardPresets: {
        mail: {
          variant: "compact",
          defaultSize: { width: 368, height: 48 },
        },
      },
    });
    expect(supportsCompactCardVariant(compactResidue, compactTheme)).toBe(true);
    expect(resolveCardPresentation(compactResidue, compactTheme).variant).toBe("compact");
    expect(
      recommendedSizeForCardVariant(
        { ...compactResidue, desktopLayout: { xPct: 0, yPct: 0, width: 368, height: 48 } },
        "compact",
        compactTheme,
      ),
    ).toEqual({ width: 368, height: 48 });
  });
});
