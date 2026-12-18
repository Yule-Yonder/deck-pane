// 纯声明式无 JS 异形微件宿主：直接将净化后的 HTML+CSS 模板渲染在宿主 DOM，按节点自动支持局部透明点击穿透
import { useEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { isTauriRuntime, openSettingsWindow, readPluginEntry } from "../shared/ipc";
import type { LoadedPlugin } from "../shared/ipc";
import { sanitizeThemeCss } from "../shared/themeEngine";
import type { CardInstance, CardTypeContribution } from "../shared/types";

interface DeclarativeCardHostProps {
  card: CardInstance;
  plugin: LoadedPlugin;
  cardType: CardTypeContribution;
  themeTokens: Record<string, string>;
  /** 仅单测或预览环境兜底模板 HTML */
  fallbackHtml?: string;
}

const WEEKDAYS_ZH = [
  "星期日",
  "星期一",
  "星期二",
  "星期三",
  "星期四",
  "星期五",
  "星期六",
];

/** 浏览器预览或双重保险用：剥离所有可执行脚本、危险标签、内联事件与 backdrop-filter */
export function sanitizeDeclarativeTemplate(rawHtml: string): string {
  const withoutDangerousTags = rawHtml
    .replace(/<script[\s\S]*?<\/script>/gi, "")
    .replace(/<\/?script[^>]*>/gi, "")
    .replace(/<iframe[\s\S]*?<\/iframe>/gi, "")
    .replace(/<\/?iframe[^>]*>/gi, "")
    .replace(/<(object|embed)[^>]*>[\s\S]*?<\/\1>/gi, "")
    .replace(/<\/?(object|embed)[^>]*>/gi, "")
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, "")
    .replace(/javascript\s*:/gi, "");
  return sanitizeThemeCss(withoutDangerousTags);
}

function populateWidgetValues(root: HTMLElement, title: string): void {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const dateText = `${now.getMonth() + 1}月${now.getDate()}日 ${WEEKDAYS_ZH[now.getDay()] ?? ""}`;

  root.querySelectorAll<HTMLElement>("[data-widget-value]").forEach((node) => {
    const key = node.getAttribute("data-widget-value");
    if (key === "time") node.textContent = `${hh}:${mm}`;
    else if (key === "seconds") node.textContent = `:${ss}`;
    else if (key === "time-full") node.textContent = `${hh}:${mm}:${ss}`;
    else if (key === "date") node.textContent = dateText;
    else if (key === "card-title") node.textContent = title;
  });
}

export function DeclarativeCardHost({
  card,
  plugin,
  cardType,
  themeTokens,
  fallbackHtml,
}: DeclarativeCardHostProps) {
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [rawHtml, setRawHtml] = useState<string | null>(
    fallbackHtml ?? null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    if (fallbackHtml !== undefined) {
      setRawHtml(fallbackHtml);
      setLoadError(null);
      return;
    }
    if (!isTauriRuntime()) {
      setRawHtml(
        `<div data-hit-region="card" style="padding:12px;border-radius:16px;background:var(--td-card-bg);color:var(--td-text-primary);"><div data-widget-value="card-title"></div><div data-widget-value="time"></div></div>`,
      );
      return;
    }

    let active = true;
    setLoadError(null);
    void readPluginEntry(plugin.manifest.id, cardType.entry)
      .then((html) => {
        if (active) setRawHtml(html);
      })
      .catch((err) => {
        if (active) {
          setLoadError(
            err instanceof Error ? err.message : "读取声明式微件失败",
          );
        }
      });
    return () => {
      active = false;
    };
  }, [cardType.entry, fallbackHtml, plugin.manifest.id]);

  useEffect(() => {
    const root = rootRef.current;
    if (!root || rawHtml === null) return;

    root.innerHTML = sanitizeDeclarativeTemplate(rawHtml);
    root.querySelectorAll<HTMLElement>("[data-widget-hit]").forEach((node) => {
      if (!node.hasAttribute("data-hit-region")) {
        node.setAttribute("data-hit-region", "card");
      }
      const shape = node.getAttribute("data-widget-hit");
      if (shape === "circle" || shape === "ellipse") {
        node.setAttribute("data-td-hit-shape", shape);
      }
    });

    root.querySelectorAll<HTMLElement>("[data-action]").forEach((btn) => {
      if (btn.dataset.widgetWired === "1") return;
      btn.dataset.widgetWired = "1";
      btn.addEventListener("click", (evt) => {
        evt.stopPropagation();
        const action = btn.getAttribute("data-action");
        if (action === "open-settings") {
          void openSettingsWindow();
        }
      });
    });

    populateWidgetValues(root, card.title);
    const needsSeconds = Boolean(
      root.querySelector('[data-widget-value="seconds"], [data-widget-value="time-full"]'),
    );
    const refreshIfVisible = () => {
      if (!document.hidden && rootRef.current) {
        populateWidgetValues(rootRef.current, card.title);
      }
    };
    const timer = window.setInterval(
      refreshIfVisible,
      needsSeconds ? 1_000 : 15_000,
    );
    document.addEventListener("visibilitychange", refreshIfVisible);

    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refreshIfVisible);
      if (rootRef.current) {
        rootRef.current.innerHTML = "";
      }
    };
  }, [card.title, rawHtml]);

  const tokenVars: Record<string, string> = {};
  for (const [k, v] of Object.entries(themeTokens)) {
    if (k.startsWith("--td-")) {
      tokenVars[k] = v;
    }
  }

  if (loadError) {
    return (
      <div className="h-full flex items-center justify-center p-2 text-[0.6875rem] text-rose-500">
        {loadError}
      </div>
    );
  }

  return (
    <div
      ref={rootRef}
      data-testid="declarative-card-host"
      style={tokenVars as CSSProperties}
      className="h-full w-full overflow-visible"
    />
  );
}
