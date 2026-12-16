import { describe, expect, it } from "vitest";
import { findEmptyDesktopSlot } from "../shared/layoutEngine";
import { computeGridFrame, GAP, PITCH, spanToPx } from "../shared/layoutTokens";
import { findSmartSlot, placeWithVerticalExpansion } from "../shared/smartSlot";

describe("智能桌面补空", () => {
  it("优先使用默认尺寸填入不重叠的空位", () => {
    const result = findSmartSlot({ width: 800, height: 600 }, [{ x: 32, y: 32, width: 300, height: 300 }], { width: 320, height: 240 });
    expect(result).not.toBeNull();
    expect(result?.width).toBe(320);
    expect(result?.height).toBe(240);
    expect(result!.x).toBeGreaterThanOrEqual(346);
  });

  it("默认尺寸放不下时绝不缩小卡片，明确返回 null", () => {
    const result = findSmartSlot({ width: 320, height: 288 }, [], { width: 320, height: 320 });
    expect(result).toBeNull();
  });

  it("画布不足最低尺寸时返回空，不伪造重叠位置", () => {
    expect(findSmartSlot({ width: 200, height: 300 }, [], { width: 320, height: 240 })).toBeNull();
  });

  it("在不规则空档中补空并与每张卡片保持安全距离", () => {
    const occupied = [
      { x: 32, y: 32, width: 320, height: 256 },
      { x: 368, y: 32, width: 320, height: 128 },
      { x: 32, y: 304, width: 192, height: 240 },
    ];
    const slot = findSmartSlot({ width: 720, height: 576 }, occupied, { width: 256, height: 240 });
    expect(slot).not.toBeNull();
    for (const card of occupied) {
      const separated = slot!.x >= card.x + card.width + 14 || card.x >= slot!.x + slot!.width + 14 || slot!.y >= card.y + card.height + 14 || card.y >= slot!.y + slot!.height + 14;
      expect(separated).toBe(true);
    }
  });

  it("整页无可用空位时扩展画布而不是重叠", () => {
    const occupied = [{ x: 32, y: 32, width: 320, height: 240 }];
    const result = placeWithVerticalExpansion({ width: 384, height: 304 }, occupied, { width: 320, height: 240 });
    expect(result).not.toBeNull();
    expect(result!.slot.y).toBeGreaterThanOrEqual(286);
    expect(result!.canvasHeight).toBeGreaterThan(304);
  });

  it("可用宽度不足时不会通过延伸高度假装放得下", () => {
    expect(placeWithVerticalExpansion({ width: 200, height: 300 }, [], { width: 320, height: 240 })).toBeNull();
  });

  it("无效的几何数据不会生成位置", () => {
    expect(findSmartSlot({ width: 800, height: 600 }, [], { width: NaN, height: 240 })).toBeNull();
    expect(findSmartSlot({ width: 800, height: 600 }, [{ x: NaN, y: 10, width: 200, height: 200 }], { width: 320, height: 240 })).toBeNull();
  });

  it("极窄局部视口真实可用宽度不足时返回 null，绝不因强行抬升 320px 产出越界槽位", () => {
    // 260px 宽扣除左右各 24px 边距仅剩 212px，放不下 240px 宽的卡片
    expect(findSmartSlot({ width: 260, height: 500 }, [], { width: 240, height: 200 })).toBeNull();
  });

  it("携带较大 safeInsets.bottom（如底部控制岛 76px）时垂直扩展必定成功且留足安全区", () => {
    const safeInsets = { top: 116, bottom: 76 };
    const occupied = [{ x: 32, y: 120, width: spanToPx(10), height: spanToPx(8) }];
    const desired = { width: spanToPx(10), height: spanToPx(8) };
    const result = placeWithVerticalExpansion(
      { width: 420, height: 460 },
      occupied,
      desired,
      safeInsets,
    );
    expect(result).not.toBeNull();
    expect(result!.slot.y).toBeGreaterThanOrEqual(120 + spanToPx(8) + GAP);
    expect(result!.slot.y + result!.slot.height + safeInsets.bottom).toBeLessThanOrEqual(
      result!.canvasHeight,
    );
  });

  it("分栏模式在完整视口配合 minCol 扫描，对齐主栅格列线且不双重扣除左边距", () => {
    const vp = { width: 1440, height: 900 };
    const frame = computeGridFrame(vp);
    const orgCols = 14;
    const slot = findSmartSlot(vp, [], { width: spanToPx(10), height: spanToPx(8) }, undefined, {
      minCol: orgCols,
    });
    expect(slot).not.toBeNull();
    // 紧贴左侧整理卡右边界（间距严格为 GAP = 16px，而非二次扣边距拉大至 40px+）
    expect(slot!.x).toBe(frame.originX + orgCols * PITCH);
  });

  it("computeGridFrame 与 findEmptyDesktopSlot 防御 NaN / Infinity / 0 视口不崩溃且坐标全有限", () => {
    for (const badVp of [
      { width: Number.NaN, height: Number.NaN },
      { width: Number.POSITIVE_INFINITY, height: 0 },
      { width: -100, height: -50 },
    ]) {
      const frame = computeGridFrame(badVp, { top: Number.NaN, bottom: Number.POSITIVE_INFINITY });
      expect(Number.isFinite(frame.viewportWidth)).toBe(true);
      expect(Number.isFinite(frame.viewportHeight)).toBe(true);
      expect(frame.cols).toBeGreaterThanOrEqual(1);
      expect(frame.rows).toBeGreaterThanOrEqual(1);

      const slot = findEmptyDesktopSlot([], { width: Number.NaN, height: 0 }, badVp);
      expect(Number.isFinite(slot.xPct)).toBe(true);
      expect(Number.isFinite(slot.yPct)).toBe(true);
      expect(Number.isFinite(slot.canvasY)).toBe(true);
      expect(slot.width).toBeGreaterThan(0);
      expect(slot.height).toBeGreaterThan(0);
    }
  });
});
