import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildPluginContextPayload } from "../shared/pluginBridge";
import { sanitizeRelativeHitShapes, type RelativeHitShape } from "../shared/hitShapes";
import { listenDesktopShortcutsChanged, readPluginEntry } from "../shared/ipc";
import type { CardInstance, DockEdge } from "../shared/types";
import {
  createWorkspaceBridge, openWorkspaceStore, workspaceDesktopChange, type SandboxLayout, type WorkspaceStore,
} from "../shared/sandboxWorkspace";
import { buildWorkspaceEntries } from "../shared/workspaceEntries";

interface Props {
  layout: SandboxLayout;
  cards: CardInstance[];
  width: number;
  height: number;
  dockEdge: DockEdge;
  themeTokens: Record<string, string>;
  visible: boolean;
  onHitChange: (id: string, shapes: RelativeHitShape[]) => void;
  onFailure: (reason: string) => void;
}

const READY_TIMEOUT = 10000;
const HIT_INTERVAL = 100;

/** 直接使用桌面视口，绝不生成 CardInstance、占用栅格或参与分页。 */
export function SandboxWorkspaceStage(props: Props) {
  const { layout, cards, width, height, themeTokens, dockEdge, visible, onHitChange } = props;
  const id = "workspace:" + layout.key;
  const frame = useRef<HTMLIFrameElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const [source, setSource] = useState<string>();
  const config = useRef<WorkspaceStore | null>(null);
  const regions = useRef<RelativeHitShape[]>([]);
  const lastContext = useRef<{ signature: string; state: object } | null>(null);
  const canReadDesktop = layout.permissions.includes("fs.read");
  const entries = useMemo(() => layout.permissions.includes("workspace.read")
    ? buildWorkspaceEntries(cards) : undefined, [cards, layout]);

  const send = useCallback((initial = false) => {
    if (!frame.current?.contentWindow || !config.current) return;
    // 首次注入等 iframe 加载。存储成功后才替换配置对象，去重时无需序列化整份图片数据。
    const previous = lastContext.current;
    if (!initial && !previous) return;
    const state = config.current.get();
    const context = {
      ...buildPluginContextPayload("desktop", dockEdge, { width, height }, themeTokens, {}),
      workspace: {
        apiVersion: 1, layoutId: layout.layoutId, variant: layout.variant,
        options: layout.options, visible: visible && !document.hidden, entries,
      },
    };
    const signature = JSON.stringify(context);
    if (!initial && previous?.signature === signature && previous.state === state) return;
    frame.current.contentWindow.postMessage({ ...context, config: state }, "*");
    lastContext.current = { signature, state };
  }, [layout, dockEdge, width, height, themeTokens, visible, entries]);

  useEffect(() => {
    send();
    const onVisibility = () => send();
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [send]);

  // 与 iframe 生命周期绑定，切换可见性、主题令牌或卡片时不重订阅。
  useEffect(() => {
    if (!canReadDesktop) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    void listenDesktopShortcutsChanged(payload => {
      if (disposed || !lastContext.current) return;
      frame.current?.contentWindow?.postMessage({
        type: "td-host-event", pluginId: layout.pluginId, event: "desktop.shortcutsChanged",
        payload: workspaceDesktopChange(payload),
      }, "*");
    }).then(stop => {
      if (disposed) stop();
      else unlisten = stop;
    }).catch(() => {
      // 订阅不可用时仍可由插件主动读取桌面，无须卸载整个工作区。
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [id, layout.pluginId, canReadDesktop]);

  useEffect(() => {
    onHitChange(id, visible ? regions.current : []);
    return () => onHitChange(id, []);
  }, [id, visible, onHitChange]);

  useEffect(() => {
    const current = latest.current.layout;
    let disposed = false;
    let timer: number | undefined;
    let previous = -Infinity;
    let lastShapes = "";
    let receive: ((event: MessageEvent) => void) | undefined;
    const fail = () => {
      if (!disposed) latest.current.onFailure("工作区无法加载，已显示原桌面。请检查插件及布局配置。");
    };
    const deadline = window.setTimeout(fail, READY_TIMEOUT);
    const flush = () => {
      timer = undefined;
      if (disposed || !latest.current.visible) return;
      previous = performance.now();
      latest.current.onHitChange(id, regions.current);
    };
    const report = (raw: unknown) => {
      if (disposed) return 0;
      const { width, height } = latest.current;
      const next = sanitizeRelativeHitShapes(raw, width, height);
      if (!next.length) throw new Error("布局至少需要一个有效的命中区域");
      window.clearTimeout(deadline);
      const signature = JSON.stringify(next);
      if (signature === lastShapes) return next.length;
      lastShapes = signature;
      regions.current = next;
      const delay = HIT_INTERVAL - (performance.now() - previous);
      if (timer === undefined) {
        if (delay <= 0) flush();
        else timer = window.setTimeout(flush, delay);
      }
      return next.length;
    };
    void Promise.all([readPluginEntry(current.pluginId, current.entry), openWorkspaceStore(current)])
      .then(([html, store]) => {
        if (disposed) return;
        if (!html.trim()) throw new Error("布局入口为空");
        config.current = store;
        const bridge = createWorkspaceBridge(current, store, () => latest.current.cards, report);
        receive = event => {
          const target = frame.current?.contentWindow;
          if (!target || event.source !== target || event.origin !== "null") return;
          if (event.data?.type === "td-workspace-error") { fail(); return; }
          void bridge.handleMessageEvent(event, target);
        };
        window.addEventListener("message", receive);
        setSource(html);
      }).catch(fail);
    return () => {
      disposed = true;
      config.current = null;
      lastContext.current = null;
      regions.current = [];
      window.clearTimeout(deadline);
      window.clearTimeout(timer);
      if (receive) window.removeEventListener("message", receive);
    };
  }, [id]);

  return (
    <section
      hidden={!visible}
      data-hit-region={visible ? "shaped-card" : undefined}
      data-card-id={id}
      data-td-hit-shape="custom"
      className="fixed inset-0 z-10"
    >
      {source && <iframe
        ref={frame}
        title="主题工作区"
        sandbox="allow-scripts"
        className="block h-full w-full border-0 bg-transparent"
        srcDoc={source}
        onLoad={() => send(true)}
      />}
    </section>
  );
}
