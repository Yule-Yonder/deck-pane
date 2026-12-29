// 插件预览图组件：卡片态铺满顶部对齐裁切 + 多图悬停切换 + 无图直接隐藏；详情态完整展示不裁切
import { useEffect, useMemo, useState } from "react";
import type { ImageCandidateGroup } from "../shared/pluginMarketMeta";

export interface PluginCardCoverProps {
  /** 截图候选组（每组代表一张图及其多源回退 URL） */
  groups: ImageCandidateGroup[];
  /** 图片 alt 文案 */
  title: string;
  /** 展示模式：cover=卡片铺满裁切，contain=详情弹窗完整展示 */
  mode?: "cover" | "contain";
  /** 额外容器类名 */
  className?: string;
  /** 通知外部当前实际成功展示的 URL（用于灯箱打开同一张可用图） */
  onResolvedSrc?: (src: string | null) => void;
}

export function PluginCardCover({
  groups,
  title,
  mode = "cover",
  className = "",
  onResolvedSrc,
}: PluginCardCoverProps) {
  // 记录每张图当前尝试到的候选索引；超出长度表示该张图所有候选都失败
  const [urlIndices, setUrlIndices] = useState<Record<string, number>>({});
  const [activePos, setActivePos] = useState(0);

  const groupsKey = useMemo(
    () => groups.map((group) => `${group.key}:${group.urls.join(",")}`).join("|"),
    [groups],
  );

  useEffect(() => {
    setUrlIndices({});
    setActivePos(0);
  }, [groupsKey]);

  const validItems = useMemo(() => {
    const list: Array<{ key: string; src: string }> = [];
    for (const group of groups) {
      const idx = urlIndices[group.key] ?? 0;
      const src = group.urls[idx];
      if (src) {
        list.push({ key: group.key, src });
      }
    }
    return list;
  }, [groups, urlIndices]);

  const safePos =
    validItems.length === 0 ? 0 : Math.min(activePos, validItems.length - 1);
  const current = validItems[safePos];

  useEffect(() => {
    onResolvedSrc?.(current?.src ?? null);
  }, [current?.src, onResolvedSrc]);

  // 无图或全部加载失败时彻底隐藏图片区，绝不渲染空灰框占位
  if (!current) {
    return null;
  }

  const total = validItems.length;
  const isContain = mode === "contain";

  const handleStep = (delta: number) => {
    if (total <= 1) return;
    setActivePos((prev) => (prev + delta + total) % total);
  };

  const handleImageError = () => {
    setUrlIndices((prev) => ({
      ...prev,
      [current.key]: (prev[current.key] ?? 0) + 1,
    }));
  };

  return (
    <div
      data-testid="plugin-card-cover"
      className={`group/shot relative w-full overflow-hidden rounded-xl border td-border-soft ${
        isContain ? "aspect-[16/10] p-2" : "h-[152px]"
      } ${className}`}
      style={
        isContain
          ? { background: "var(--td-item-bg)" }
          : undefined
      }
    >
      <img
        key={current.src}
        src={current.src}
        alt={`${title} 预览图`}
        loading="lazy"
        data-testid="plugin-card-cover-img"
        className={
          isContain
            ? "h-full w-full rounded-lg object-contain"
            : "block h-full w-full object-cover object-top"
        }
        onError={handleImageError}
      />

      {total > 1 && !isContain && (
        <>
          <button
            type="button"
            aria-label="上一张预览图"
            data-testid="plugin-cover-prev"
            onClick={(event) => {
              event.stopPropagation();
              handleStep(-1);
            }}
            className="absolute top-1/2 left-2 grid h-6 w-6 -translate-y-1/2 cursor-pointer place-items-center rounded-full border text-sm font-semibold opacity-0 shadow-sm transition-opacity group-hover/shot:opacity-100"
            style={{
              background: "rgba(var(--td-card-rgb) / 0.88)",
              borderColor: "var(--td-card-border)",
              color: "var(--td-text-primary)",
            }}
          >
            ‹
          </button>
          <button
            type="button"
            aria-label="下一张预览图"
            data-testid="plugin-cover-next"
            onClick={(event) => {
              event.stopPropagation();
              handleStep(1);
            }}
            className="absolute top-1/2 right-2 grid h-6 w-6 -translate-y-1/2 cursor-pointer place-items-center rounded-full border text-sm font-semibold opacity-0 shadow-sm transition-opacity group-hover/shot:opacity-100"
            style={{
              background: "rgba(var(--td-card-rgb) / 0.88)",
              borderColor: "var(--td-card-border)",
              color: "var(--td-text-primary)",
            }}
          >
            ›
          </button>
          <div
            data-testid="plugin-cover-dots"
            className="pointer-events-none absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full border px-1.5 py-1 opacity-0 transition-opacity group-hover/shot:opacity-100"
            style={{
              background: "rgba(var(--td-card-rgb) / 0.82)",
              borderColor: "var(--td-card-border)",
            }}
          >
            {validItems.map((item, idx) => (
              <span
                key={item.key}
                className="h-1.5 rounded-full transition-all"
                style={{
                  width: idx === safePos ? 12 : 5,
                  background:
                    idx === safePos
                      ? "var(--td-accent)"
                      : "var(--td-text-muted)",
                }}
              />
            ))}
          </div>
          <span
            data-testid="plugin-cover-counter"
            className="pointer-events-none absolute right-2 bottom-2 rounded-full border px-2 py-0.5 text-[0.625rem] font-semibold"
            style={{
              background: "rgba(var(--td-card-rgb) / 0.9)",
              borderColor: "var(--td-card-border)",
              color: "var(--td-text-primary)",
            }}
          >
            {safePos + 1} / {total}
          </span>
        </>
      )}
    </div>
  );
}
