import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SandboxWorkspaceStage } from "../components/SandboxWorkspaceStage";
import { listenDesktopShortcutsChanged, readPluginEntry, readWorkspaceLayoutConfig } from "../shared/ipc";
import type { CardInstance } from "../shared/types";

vi.mock("../shared/ipc", async importOriginal => ({
  ...await importOriginal<typeof import("../shared/ipc")>(),
  readPluginEntry: vi.fn(async () => "<main>测试工作区</main>"),
  readWorkspaceLayoutConfig: vi.fn(async () => ({ display: "compact" })),
  listenDesktopShortcutsChanged: vi.fn(async () => () => {}),
}));

function input() {
  return {
    layout: {
      pluginId: "test.layout", layoutId: "desk", key: "test", entry: "dist/index.html",
      permissions: ["workspace.read"],
    },
    width: 1200, height: 800, visible: true,
    dockEdge: "bottom" as const, themeTokens: { "--td-accent": "gold" },
    onHitChange: vi.fn(), onFailure: vi.fn(),
    cards: [{
      id: "card", kind: "container", title: "工具", hidden: false,
      items: [{ id: "project", type: "file", title: "项目", targetPath: "C:\\local\\demo.md" }],
    }] as CardInstance[],
  };
}

describe("沙箱工作区桌面接线", () => {
  const listen = vi.mocked(listenDesktopShortcutsChanged);
  beforeEach(() => { listen.mockClear(); });

  it("挂载独立 iframe，向同一实例推送主题、容器变化和暂停信号", async () => {
    const props = input();
    const { rerender, unmount } = render(<SandboxWorkspaceStage {...props} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
    expect(frame.srcdoc).toContain("测试工作区");
    expect(readPluginEntry).toHaveBeenCalledWith("test.layout", "dist/index.html");
    expect(readWorkspaceLayoutConfig).toHaveBeenCalledWith("test.layout", "desk");
    const sent = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    const first = sent.mock.calls.at(-1)?.[0];
    expect(first).toMatchObject({
      type: "td-plugin-context", config: { display: "compact" },
      workspace: { visible: true, entries: [{ id: "card", items: [{ title: "项目" }] }] },
    });
    expect(JSON.stringify(first)).not.toContain("demo.md");
    rerender(<SandboxWorkspaceStage {...props} layout={{ ...props.layout }} cards={[...props.cards]}
      themeTokens={{ ...props.themeTokens }} />);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(listen).not.toHaveBeenCalled();
    rerender(<SandboxWorkspaceStage {...props} cards={[]} themeTokens={{"--td-accent":"blue"}} visible={false}/>);
    expect(screen.getByTitle("主题工作区")).toBe(frame);
    expect(sent.mock.calls.at(-1)?.[0]).toMatchObject({
      workspace: { visible:false, entries:[] }, themeTokens: {"--td-accent":"blue"},
    });
    unmount();
    expect(props.onHitChange).toHaveBeenLastCalledWith("workspace:test", []);
  });

  it("仅 fs.read 授权的工作区接收桌面事件，刷新上下文不重复订阅，卸载后不再推送", async () => {
    const stop = vi.fn();
    listen.mockResolvedValueOnce(stop);
    const props = input();
    props.layout.permissions = ["fs.read"];
    const { rerender, unmount } = render(<SandboxWorkspaceStage {...props} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    const sent = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    rerender(<SandboxWorkspaceStage {...props} width={950} layout={{ ...props.layout }} />);
    expect(listen).toHaveBeenCalledTimes(1);
    const notify = listen.mock.calls[0][0];
    const item = { name: "画板", path: "D:\\画板.lnk", kind: "app" };
    sent.mockClear();
    notify({ shortcuts: [{ ...item, scope: "user", iconDataUrl: "测试图标" }], renames: [] });
    expect(sent).toHaveBeenCalledWith({
      type: "td-host-event", pluginId: props.layout.pluginId, event: "desktop.shortcutsChanged",
      payload: { shortcuts: [{ ...item, iconSrc: "测试图标" }], renames: [] },
    }, "*");
    unmount();
    expect(stop).toHaveBeenCalledTimes(1);
    notify({ shortcuts: [], renames: [] });
    expect(sent).toHaveBeenCalledTimes(1);
  });

  it("切换插件时立即丢弃旧回调，迟到的订阅仍会注销", async () => {
    const props = input();
    props.layout.permissions = ["fs.read"];
    const stop = vi.fn();
    let finish!: (fn: () => void) => void;
    listen.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<SandboxWorkspaceStage key="first" {...props} />);
    const first = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    fireEvent.load(first);
    const notify = listen.mock.calls[0][0];
    rerender(<SandboxWorkspaceStage key="second" {...input()} />);
    const second = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    const sent = vi.spyOn(second.contentWindow!, "postMessage");
    fireEvent.load(second);
    sent.mockClear();
    notify({ shortcuts: [], renames: [] });
    expect(sent).not.toHaveBeenCalled();
    await act(async () => { finish(stop); });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(listen).toHaveBeenCalledTimes(1);
  });

  it("订阅失败仍可加载工作区，刷新 iframe 重新注入初始上下文", async () => {
    listen.mockRejectedValueOnce(new Error("订阅失败"));
    const props = input();
    props.layout.permissions = ["fs.read"];
    render(<SandboxWorkspaceStage {...props} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    const sent = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    fireEvent.load(frame);
    expect(sent).toHaveBeenCalledTimes(2);
    expect(props.onFailure).not.toHaveBeenCalled();
  });

  it("仅接收对应沙箱的消息，命中限制在视口内", async () => {
    const props = input();
    render(<SandboxWorkspaceStage {...props} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    const data = {
      type:"td-rpc-request", reqId:"1", pluginId:"test.layout", method:"hitRegion.setShapes",
      params:{ shapes:[{kind:"rect", x:10, y:20, width:5000, height:5000}] },
    };
    props.onHitChange.mockClear();
    act(() => { window.dispatchEvent(new MessageEvent("message", { origin:"null", source:window, data })); });
    expect(props.onHitChange).not.toHaveBeenCalled();
    act(() => { window.dispatchEvent(new MessageEvent("message", { origin:"null", source:frame.contentWindow, data })); });
    expect(props.onHitChange).toHaveBeenCalledWith("workspace:test", [
      {kind:"rect", x:10, y:20, width:1190, height:780},
    ]);
    // 首次命中已记录真实的 performance.now()，只推进定时器，保持时钟基准一致。
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { origin:"null", source:frame.contentWindow, data }));
        vi.advanceTimersByTime(150);
      });
      expect(props.onHitChange).toHaveBeenCalledTimes(1);
      data.params.shapes[0].width = 240;
      act(() => {
        window.dispatchEvent(new MessageEvent("message", { origin:"null", source:frame.contentWindow, data }));
        vi.advanceTimersByTime(150);
      });
      expect(props.onHitChange).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("不向未授权布局发送入口，配置损坏时不挂载脚本", async () => {
    const props = input();
    props.layout.permissions = [];
    const { unmount } = render(<SandboxWorkspaceStage {...props} />);
    const frame = await screen.findByTitle<HTMLIFrameElement>("主题工作区");
    const send = vi.spyOn(frame.contentWindow!, "postMessage");
    fireEvent.load(frame);
    expect(JSON.stringify(send.mock.calls.at(-1)?.[0])).not.toContain("项目");
    unmount();
    vi.mocked(readWorkspaceLayoutConfig).mockRejectedValueOnce(new Error("配置损坏"));
    render(<SandboxWorkspaceStage {...props} />);
    await waitFor(() => expect(props.onFailure).toHaveBeenCalledTimes(1));
    expect(screen.queryByTitle("主题工作区")).toBeNull();
  });
});
