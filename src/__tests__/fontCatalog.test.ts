// 字体分类与中文优先排序的纯函数单测
//
// 这组规则解决的是「一打开满屏 Bahnschrift 变体、中文字体被挤到后面甚至截断」，
// 所以除了分类本身，还专门盯住两件事：衍生子字重靠后、截断前也不会丢中文字体。
import { describe, expect, it } from "vitest";
import {
  classifyFontFamily,
  filterFontFamilies,
  isDerivedFontVariant,
  pickVisibleFonts,
  sortFontFamilies,
} from "../components/FontSettingsSection";

describe("classifyFontFamily 字体分类", () => {
  it("含中文字符或常见中文家族名归为中文推荐", () => {
    for (const name of [
      "微软雅黑",
      "思源黑体",
      "Microsoft YaHei",
      "Microsoft YaHei UI",
      "SimSun",
      "NSimSun",
      "SimHei",
      "KaiTi",
      "FangSong",
      "PingFang SC",
      "Source Han Sans SC",
      "Noto Sans CJK SC",
      "Noto Serif CJK JP",
      "LXGW WenKai",
      "HarmonyOS Sans SC",
      "Sarasa Mono SC",
    ]) {
      expect(classifyFontFamily(name), name).toBe("cjk");
    }
  });

  it("等宽编程字体归为 mono，且中文家族优先于 mono 规则", () => {
    for (const name of [
      "Cascadia Mono",
      "Cascadia Code",
      "Consolas",
      "JetBrains Mono",
      "Fira Code",
      "Source Code Pro",
      "Courier New",
      "Iosevka Mono",
    ]) {
      expect(classifyFontFamily(name), name).toBe("mono");
    }
    // Sarasa Mono SC 名字里有 Mono，但它首先是中文字体
    expect(classifyFontFamily("Sarasa Mono SC")).toBe("cjk");
  });

  it("其余西文字体归为西文 / 其它，空名回退 latin", () => {
    for (const name of ["Segoe UI", "Arial", "Bahnschrift", "Bahnschrift Light", "Georgia"]) {
      expect(classifyFontFamily(name), name).toBe("latin");
    }
    expect(classifyFontFamily("")).toBe("latin");
    expect(classifyFontFamily("   ")).toBe("latin");
  });
});

describe("isDerivedFontVariant 衍生子字重", () => {
  it("识别字重/字形后缀与 Bahnschrift 系列", () => {
    for (const name of [
      "Bahnschrift",
      "Bahnschrift Light",
      "Bahnschrift SemiBold Condensed",
      "Segoe UI Semibold",
      "Segoe UI Light",
      "Arial Bold",
    ]) {
      expect(isDerivedFontVariant(name), name).toBe(true);
    }
  });

  it("正常家族名不算衍生变体", () => {
    for (const name of [
      "Arial",
      "Consolas",
      "Microsoft YaHei UI",
      "Source Han Sans SC",
      "Segoe UI",
      "PingFang SC",
    ]) {
      expect(isDerivedFontVariant(name), name).toBe(false);
    }
  });
});

describe("sortFontFamilies 中文优先排序", () => {
  it("按 中文推荐 → 等宽编程 → 西文/其它 排序，同类内衍生子字重靠后", () => {
    const input = [
      "Bahnschrift Light",
      "Arial",
      "Bahnschrift",
      "Consolas",
      "Segoe UI",
      "Microsoft YaHei UI",
      "Cascadia Mono",
      "Source Han Sans SC",
    ];
    const sorted = sortFontFamilies(input);

    // 中文推荐整体排在最前
    expect(sorted.slice(0, 2).sort()).toEqual(
      ["Microsoft YaHei UI", "Source Han Sans SC"].sort(),
    );
    // 等宽编程居中
    expect(sorted.slice(2, 4).sort()).toEqual(
      ["Cascadia Mono", "Consolas"].sort(),
    );
    // 西文与其它在最后，Bahnschrift 的两个变体排在 Arial / Segoe UI 之后
    expect(sorted.slice(4)).toEqual([
      "Arial",
      "Segoe UI",
      "Bahnschrift",
      "Bahnschrift Light",
    ]);
    // 不修改入参
    expect(input[0]).toBe("Bahnschrift Light");
  });

  it("Bahnschrift 变体不会压过中文字体", () => {
    const manyBahnschrift = Array.from(
      { length: 30 },
      (_, index) => `Bahnschrift Variant ${index}`,
    );
    const sorted = sortFontFamilies(["Microsoft YaHei UI", ...manyBahnschrift]);
    expect(sorted[0]).toBe("Microsoft YaHei UI");
    expect(sorted[1]?.startsWith("Bahnschrift")).toBe(true);
  });
});

describe("filterFontFamilies / pickVisibleFonts 过滤与截断", () => {
  const fonts = sortFontFamilies([
    "Bahnschrift Light",
    "Bahnschrift",
    "Arial",
    "Consolas",
    "Microsoft YaHei UI",
    "Source Han Sans SC",
  ]);

  it("按分类过滤", () => {
    expect(filterFontFamilies(fonts, "cjk", "")).toEqual([
      "Microsoft YaHei UI",
      "Source Han Sans SC",
    ]);
    expect(filterFontFamilies(fonts, "mono", "")).toEqual(["Consolas"]);
    expect(filterFontFamilies(fonts, "latin", "")).toEqual([
      "Arial",
      "Bahnschrift",
      "Bahnschrift Light",
    ]);
    expect(filterFontFamilies(fonts, "all", "")).toHaveLength(6);
  });

  it("关键词大小写不敏感，空关键词等于不过滤", () => {
    expect(filterFontFamilies(fonts, "all", "BAHN")).toEqual([
      "Bahnschrift",
      "Bahnschrift Light",
    ]);
    expect(filterFontFamilies(fonts, "all", "  ")).toHaveLength(6);
    expect(filterFontFamilies(fonts, "all", "不存在的字体")).toEqual([]);
  });

  it("截断只作用在筛选之后：中文字体不会被大量西文字体挤掉", () => {
    const manyLatin = Array.from({ length: 300 }, (_, index) => `Latin Font ${index}`);
    const sorted = sortFontFamilies([
      ...manyLatin,
      "Microsoft YaHei UI",
      "Source Han Sans SC",
    ]);
    const visible = pickVisibleFonts(sorted, "all", "", 50);
    expect(visible).toHaveLength(50);
    expect(visible.slice(0, 2)).toEqual([
      "Microsoft YaHei UI",
      "Source Han Sans SC",
    ]);
  });
});
