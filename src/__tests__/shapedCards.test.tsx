// 异形卡片（Shaped Cards）Phase B–D 测试：几何命中裁剪、Bridge RPC、CardShell/PluginCardHost 与 DeclarativeCardHost
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CardShell } from "../components/CardShell";
import { DeclarativeCardHost } from "../components/DeclarativeCardHost";
import { PluginCardHost } from "../components/PluginCardHost";
import { CardLayerProvider } from "../shared/cardLayer";
import {
  collectDesktopHitRegions,
  sanitizeRelativeHitShapes,
  SHAPED_SAFETY_ANCHOR_PX,
} from "../shared/hitShapes";
import type { LoadedPlugin } from "../shared/ipc";
import { PluginBridgeHost } from "../shared/pluginBridge";
import type { CardInstance } from "../shared/types";

afterEach(() => {
  cleanup();
});

function makePlugin(
  overrides: Partial<
    NonNullable<LoadedPlugin["manifest"]["contributes"]["cardTypes"]>[number]
  > = {},
): LoadedPlugin {
  return {
    manifest: {
      apiVersion: "1.0",
      id: "demo.shaped",
      name: "异形插件",
      version: "1.0.0",
      permissions: [],
      contributes: {
        cardTypes: [
          {
            typeId: "pet-card",
            title: "桌宠挂件",
            entry: "pet.html",
            rendering: "sandbox",
            shell: "shaped",
            hitShape: "circle",
            dragMode: "body",
            drawerBehavior: "desktopOnly",
            resizable: false,
            defaultSize: { width: 240, height: 240 },
            ...overrides,
          },
        ],
      },
    },
    pluginDir: "D:/Plugins/demo.shaped",
    themes: [],
  };
}

function makeCard(overrides: Partial<CardInstance> = {}): CardInstance {
  return {
    id: "shaped-1",
    kind: "plugin",
    pluginTypeId: "pet-card",
    title: "桌宠挂件",
    pinnedInDrawer: false,
    hidden: false,
    drawerOrder: 0,
    desktopLayout: { xPct: 0.2, yPct: 0.2, width: 240, height: 240 },
    items: [],
    ...overrides,
  };
}

describe("hitShapes 几何裁剪与物理命中采集", () => {
  it("sanitizeRelativeHitShapes 强制裁剪超界坐标并均匀抽稀超长多边形", () => {
    const many = Array.from({ length: 64 }, (_, i) => [
      120 + Math.cos((i / 64) * Math.PI * 2) * 80,
      120 + Math.sin((i / 64) * Math.PI * 2) * 80,
    ]);
    const sanitized = sanitizeRelativeHitShapes(
      [
        { kind: "rect", x: -20, y: 10, width: 400, height: 50 },
        { kind: "ellipse", cx: 120, cy: 120, rx: 999, ry: 50 },
        { kind: "polygon", points: many },
        { kind: "rect", x: 10, y: 10, width: 0, height: 20 },
      ],
      240,
      240,
    );
    expect(sanitized).toHaveLength(3);
    expect(sanitized[0]).toEqual({ kind: "rect", x: 0, y: 10, width: 240, height: 50 });
    expect(sanitized[1]).toEqual({ kind: "ellipse", cx: 120, cy: 120, rx: 120, ry: 50 });
    expect(sanitized[2].kind).toBe("polygon");
    if (sanitized[2].kind === "polygon") {
      expect(sanitized[2].points).toHaveLength(32);
    }
  });

  it("collectDesktopHitRegions 为 circle 派生 Ellipse，为空 custom 保留安全抓手", () => {
    const root = document.createElement("div");

    const circleEl = document.createElement("section");
    circleEl.setAttribute("data-hit-region", "shaped-card");
    circleEl.setAttribute("data-card-id", "c-circle");
    circleEl.setAttribute("data-td-hit-shape", "circle");
    circleEl.getBoundingClientRect = () =>
      ({ left: 100, top: 80, right: 300, bottom: 280, width: 200, height: 200 }) as DOMRect;
    root.appendChild(circleEl);

    const customEmptyEl = document.createElement("section");
    customEmptyEl.setAttribute("data-hit-region", "shaped-card");
    customEmptyEl.setAttribute("data-card-id", "c-custom-empty");
    customEmptyEl.setAttribute("data-td-hit-shape", "custom");
    customEmptyEl.getBoundingClientRect = () =>
      ({ left: 400, top: 100, right: 600, bottom: 300, width: 200, height: 200 }) as DOMRect;
    root.appendChild(customEmptyEl);

    const res = collectDesktopHitRegions(root, {
      dpr: 1.5,
      originX: 0,
      originY: 0,
      viewportWidth: 1920,
      viewportHeight: 1080,
      customShapesByCard: new Map(),
    });
    expect(res.hasNonRectShape).toBe(true);
    expect(res.shapes[0]).toEqual({
      kind: "ellipse",
      cx: 300,
      cy: 270,
      rx: 150,
      ry: 150,
    });
    expect(res.shapes[1]).toEqual({
      kind: "rect",
      x: 600,
      y: 150,
      width: SHAPED_SAFETY_ANCHOR_PX * 1.5,
      height: SHAPED_SAFETY_ANCHOR_PX * 1.5,
    });
  });
});

describe("PluginBridgeHost 异形命中区与拖拽白名单", () => {
  it("允许免权调用 hitRegion.setShapes 与 card.requestDrag，仍阻断 vault.*", async () => {
    const hitSpy = vi.fn(async () => ({ ok: true }));
    const dragSpy = vi.fn(async () => ({ moved: true }));
    const host = new PluginBridgeHost("demo.shaped", [], {
      hitRegionSetShapes: hitSpy,
      cardRequestDrag: dragSpy,
    });

    const okHit = await host.handleRpc({
      reqId: "r1",
      method: "hitRegion.setShapes",
      params: { shapes: [] },
    });
    expect(okHit.error).toBeUndefined();
    expect(hitSpy).toHaveBeenCalledTimes(1);

    const okDrag = await host.handleRpc({
      reqId: "r2",
      method: "card.requestDrag",
      params: { dx: 16, dy: 0 },
    });
    expect(okDrag.error).toBeUndefined();
    expect(dragSpy).toHaveBeenCalledTimes(1);

    const blocked = await host.handleRpc({ reqId: "r3", method: "vault.read" });
    expect(blocked.error).toContain("安全限制");
  });
});

describe("CardShell 与 PluginCardHost 异形外壳行为", () => {
  it("shell=shaped 且 resizable=false 隐藏缩放柄、在抽屉回退 standard", () => {
    const card = makeCard();
    const { container, rerender } = render(
      <CardShell
        card={card}
        layoutLocked={false}
        shell="shaped"
        hitShape="circle"
        resizable={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>圆钟</div>
      </CardShell>,
    );
    const sec = container.querySelector("section") as HTMLElement;
    expect(sec.dataset.tdCardShell).toBe("shaped");
    expect(sec.dataset.tdHitShape).toBe("circle");
    expect(sec.getAttribute("data-hit-region")).toBe("shaped-card");
    expect(sec.style.backgroundColor).toBe("transparent");
    expect(screen.queryByRole("separator", { name: "调整卡片尺寸" })).toBeNull();

    fireEvent.mouseEnter(sec);
    const hoverToolbar = screen.getByTestId("shaped-hover-toolbar");
    expect(hoverToolbar.getAttribute("data-hit-region")).toBe("card");
    // 默认锚定在卡片外侧上方（bottom-full），绝不压住卡片内部交互按钮
    expect(hoverToolbar.className).toContain("bottom-full");
    expect(hoverToolbar.className).toContain("pb-1.5");

    // 卡片贴近屏幕上边缘时自动翻转到卡片外侧下方（top-full），防止裁切
    rerender(
      <CardShell
        card={{
          ...card,
          desktopLayout: { ...card.desktopLayout, yPct: 0.01 },
        }}
        layoutLocked={false}
        shell="shaped"
        hitShape="circle"
        resizable={false}
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>贴顶圆钟</div>
      </CardShell>,
    );
    expect(screen.getByTestId("shaped-hover-toolbar").className).toContain("top-full");
    expect(screen.getByTestId("shaped-hover-toolbar").className).toContain("pt-1.5");

    rerender(
      <CardShell
        card={card}
        layoutLocked={false}
        variant="drawer"
        shell="shaped"
        hitShape="circle"
        onUpdateCard={vi.fn()}
        onUpdateLayout={vi.fn()}
        onDeleteCard={vi.fn()}
      >
        <div>抽屉兜底</div>
      </CardShell>,
    );
    const drawerSec = container.querySelector("section") as HTMLElement;
    expect(drawerSec.dataset.tdCardShell).toBe("standard");
    expect(drawerSec.dataset.tdHitShape).toBe("rect");
  });

  it("悬停异形卡片或展开选项菜单时临时抬升 z-index 高于邻近卡片且低于悬浮球(70)，离开后回落", () => {
    const card = makeCard();
    const { container } = render(
      <CardLayerProvider
        value={{
          getCardZIndex: () => 21,
          bringToFront: vi.fn(),
        }}
      >
        <CardShell
          card={card}
          layoutLocked={false}
          shell="shaped"
          hitShape="rect"
          resizable={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        >
          <div>胶囊</div>
        </CardShell>
      </CardLayerProvider>,
    );
    const sec = container.querySelector("section") as HTMLElement;
    expect(sec.style.zIndex).toBe("21");

    fireEvent.mouseEnter(sec);
    expect(Number(sec.style.zIndex)).toBeGreaterThanOrEqual(68);
    expect(Number(sec.style.zIndex)).toBeLessThan(70);

    fireEvent.mouseLeave(sec);
    expect(sec.style.zIndex).toBe("21");
  });

  it("PluginCardHost 将 hitRegion.setShapes 上报转发到 CardLayerProvider.onShapedHitChange", async () => {
    const onShapedHitChange = vi.fn();
    const plugin = makePlugin({ hitShape: "custom" });
    const card = makeCard();
    const { container } = render(
      <CardLayerProvider
        value={{
          getCardZIndex: () => 20,
          bringToFront: vi.fn(),
          onShapedHitChange,
        }}
      >
        <PluginCardHost
          card={card}
          plugin={plugin}
          dockEdge="right"
          themeTokens={{}}
          layoutLocked={false}
          onUpdateCard={vi.fn()}
          onUpdateLayout={vi.fn()}
          onDeleteCard={vi.fn()}
        />
      </CardLayerProvider>,
    );

    const iframe = container.querySelector("iframe") as HTMLIFrameElement;
    expect(iframe).not.toBeNull();
    window.dispatchEvent(
      new MessageEvent("message", {
        origin: "null",
        source: iframe.contentWindow,
        data: {
          type: "td-rpc-request",
          pluginId: "demo.shaped",
          reqId: "req-shape-1",
          method: "hitRegion.setShapes",
          params: {
            shapes: [{ kind: "ellipse", cx: 120, cy: 120, rx: 300, ry: 80 }],
          },
        },
      }),
    );

    await waitFor(() => {
      expect(onShapedHitChange).toHaveBeenCalledWith("shaped-1", [
        { kind: "ellipse", cx: 120, cy: 120, rx: 120, ry: 80 },
      ]);
    });
  });
});

describe("DeclarativeCardHost 纯声明式无 JS 微件", () => {
  it("直渲净化 HTML、禁止脚本与 backdrop-filter 并标记局部穿透节点", () => {
    const plugin = makePlugin({ rendering: "declarative", entry: "clock.html" });
    const card = makeCard({ title: "圆形时钟" });
    const { container } = render(
      <DeclarativeCardHost
        card={card}
        plugin={plugin}
        cardType={plugin.manifest.contributes.cardTypes![0]}
        themeTokens={{ "--td-text-primary": "#ffffff" }}
        fallbackHtml={`
          <style>.dial{backdrop-filter:blur(10px);color:var(--td-text-primary);}</style>
          <div class="dial" data-widget-hit="circle" onclick="alert(1)">
            <span data-widget-value="card-title"></span>
            <span data-widget-value="time"></span>
          </div>
          <script>window.hacked=true</script>
        `}
      />,
    );

    const host = screen.getByTestId("declarative-card-host");
    expect(host.querySelector("iframe")).toBeNull();
    expect(host.querySelector("script")).toBeNull();
    expect(host.innerHTML).not.toContain("backdrop-filter");
    expect(host.innerHTML).not.toContain("onclick");
    expect(host.textContent).toContain("圆形时钟");
    expect(host.textContent).toMatch(/\d{2}:\d{2}/);
    const dial = container.querySelector(".dial") as HTMLElement;
    expect(dial.getAttribute("data-hit-region")).toBe("card");
    expect(dial.getAttribute("data-td-hit-shape")).toBe("circle");
  });
});
