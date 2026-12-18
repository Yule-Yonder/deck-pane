import { memo, useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, PointerEvent, ReactNode } from "react";
import { ChevronLeft, ChevronRight, Layers3 } from "lucide-react";
import type { DesktopShortcut } from "../shared/ipc";
import { ORBIT_STYLES, projectShortcuts } from "../shared/organizerLayout";
import type { OrbitStyle, OrganizerLayout } from "../shared/organizerLayout";
import { createRafThrottle } from "../shared/rafScheduler";
import { AreaBackground } from "./OrganizerWallpaper";
import "./OrganizerOrbit.css";

// 莫比乌斯带绕一圈后两条边交换。将带面投影到背景，随容器缩放。
const Ribbon = memo(function Ribbon() {
  const strips = Array.from({ length: 11 }, (_, i) => {
    const edge = (i - 5) * 2.4;
    const path = Array.from({ length: 121 }, (_, n) => {
      const t = (Math.PI * n) / 60;
      const radius = 42 + edge * Math.cos(t / 2);
      const x = 50 + radius * Math.sin(t);
      const y = 50 + radius * Math.cos(t) * 0.76 + edge * Math.sin(t / 2);
      return (n ? "L" : "M") + x.toFixed(2) + " " + y.toFixed(2);
    }).join("");
    return (
      <path
        key={i}
        d={path}
        fill="none"
        stroke="currentColor"
        strokeWidth={i % 5 ? 0.15 : 0.34}
      />
    );
  });
  return (
    <svg
      viewBox="0 0 100 100"
      preserveAspectRatio="none"
      aria-hidden="true"
      className="absolute inset-0 w-full h-full opacity-25 text-[var(--td-accent)] pointer-events-none"
    >
      {strips}
    </svg>
  );
});

interface Props {
  style: OrbitStyle;
  layout: OrganizerLayout;
  items: DesktopShortcut[];
  gridStyle: CSSProperties;
  renderTile: (item: DesktopShortcut) => ReactNode;
}

// 卡片运动期间只更新外层变换，避免每一帧重建图标。
const OrbitTiles = memo(function OrbitTiles({
  items,
  gridStyle,
  renderTile,
}: Omit<Props, "layout" | "style">) {
  return (
    <div className="grid" style={gridStyle}>
      {items.map((item) => renderTile(item))}
    </div>
  );
});

function wrap(index: number, count: number) {
  return ((index % count) + count) % count;
}

// 共用同一组分区和旋转进度，切换样式时保留当前分区与滚动位置。
function transformCard(style: OrbitStyle, offset: number) {
  const distance = Math.abs(offset);
  const side = Math.max(-1, Math.min(1, offset));
  if (style === "gallery") {
    // 卡廊：两翼向内折，前卡保持正面，侧卡露出可点选的边缘。
    const x = side * 65 + offset * 19;
    return `translate3d(${x}%, 0, ${-distance * 215}px) rotateY(${-side * 58}deg)`;
  }
  if (style === "fan") {
    // 扇面：绕下沿展开，露出两边分区的标题与色带。
    return `translate3d(${side * 25 + offset * 6}%, ${-distance * 12}%, ${-distance * 165}px) rotateZ(${offset * 17}deg)`;
  }
  const angle = (offset * Math.PI) / 2.9;
  const depth = 1 - Math.cos(angle);
  const twist = Math.sin(angle / 2);
  return [
    `translate3d(${Math.sin(angle) * 78}%, ${-depth * 32 + twist * 8}%, ${-depth * 340}px)`,
    `rotateY(${-Math.sin(angle) * 52}deg) rotateZ(${twist * 18}deg) scale(${1 - depth * 0.19})`,
  ].join(" ");
}

export function OrganizerOrbit({
  style,
  layout,
  items,
  gridStyle,
  renderTile,
}: Props) {
  const cards = useMemo(() => {
    const groups = projectShortcuts(layout, items);
    const result = layout.areas.map((area) => ({
      id: area.id,
      name: area.name,
      wallpaper: area.wallpaper,
      items: groups.get(area.id)!,
    }));
    const loose = groups.get("")!;
    if (loose.length)
      result.push({
        id: "",
        name: "未分区",
        wallpaper: undefined,
        items: loose,
      });
    return result;
  }, [layout, items]);
  const count = cards.length;
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [fraction, setFraction] = useState(0);
  const [isAnimating, setIsAnimating] = useState(false);
  const lastWheel = useRef(-Infinity);
  const throttledFractionRef = useRef<ReturnType<typeof createRafThrottle<[number]>> | null>(null);
  if (!throttledFractionRef.current) {
    throttledFractionRef.current = createRafThrottle((val: number) => setFraction(val));
  }
  useEffect(() => () => throttledFractionRef.current?.cancel(), []);
  const drag = useRef<{
    id: number;
    x: number;
    y: number;
    distance: number;
  } | null>(null);
  const suppress = useRef(false);
  const animated = useRef(0);
  const current = wrap(index, count || 1);
  useEffect(() => {
    let frame = 0;
    const start = animated.current;
    const reduced = window.matchMedia?.(
      "(prefers-reduced-motion: reduce)",
    ).matches;
    if (reduced || start === index) {
      animated.current = index;
      setProgress(index);
      setIsAnimating(false);
      return;
    }
    setIsAnimating(true);
    const from = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, Math.max(0, (now - from) / 380));
      animated.current = index + (start - index) * Math.pow(1 - t, 3);
      setProgress(animated.current);
      if (t < 1) {
        frame = requestAnimationFrame(tick);
      } else {
        setIsAnimating(false);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      setIsAnimating(false);
    };
  }, [index]);
  function rotate(step: number) {
    if (count > 1) setIndex((i) => i + step);
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    if (!e.buttons) {
      throttledFractionRef.current?.cancel();
      drag.current = null;
      setFraction(0);
      return;
    }
    const dx = e.clientX - start.x;
    if (
      !start.distance &&
      (Math.abs(dx) < 7 || Math.abs(dx) < Math.abs(e.clientY - start.y))
    )
      return;
    if (!start.distance) e.currentTarget.setPointerCapture(start.id);
    start.distance = dx;
    suppress.current = true;
    throttledFractionRef.current?.schedule(
      Math.max(
        -1,
        Math.min(1, -dx / Math.max(100, e.currentTarget.clientWidth * 0.48)),
      ),
    );
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start || start.id !== e.pointerId) return;
    throttledFractionRef.current?.cancel();
    drag.current = null;
    if (e.type === "pointerup" && Math.abs(start.distance) > 32) {
      animated.current = progress + fraction;
      setProgress(animated.current);
      rotate(-Math.sign(start.distance));
    }
    setFraction(0);
  }
  if (!count) return <div className="m-auto text-xs">暂无桌面项目</div>;
  const position = progress + fraction;
  const center = Math.round(position);
  // 只渲染正面与相邻卡片，避免分区较多时同时加载所有壁纸和应用图标。
  const slots = count === 1 ? [0] : count <= 3 ? [-1, 0, 1] : [-2, -1, 0, 1, 2];
  return (
    <div
      className="organizer-orbit flex-1 min-h-0 flex flex-col"
      tabIndex={0}
      role="region"
      data-style={style}
      aria-label={`分区 ${ORBIT_STYLES[style]}`}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLSelectElement) return;
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.stopPropagation();
          e.preventDefault();
          rotate(e.key === "ArrowLeft" ? -1 : 1);
        }
      }}
      onWheel={(e) => {
        e.stopPropagation();
        if (e.ctrlKey || count < 2) return;
        const list = (e.target as HTMLElement).closest<HTMLElement>(
          ".orbit-items",
        );
        const horizontal = Math.abs(e.deltaX) > Math.abs(e.deltaY);
        if (
          !horizontal &&
          list &&
          (e.deltaY < 0
            ? list.scrollTop > 0
            : list.scrollTop + list.clientHeight < list.scrollHeight - 1)
        )
          return;
        const delta = horizontal ? e.deltaX : e.deltaY;
        const now = performance.now();
        if (delta && now - lastWheel.current > 320) {
          lastWheel.current = now;
          rotate(Math.sign(delta));
        }
      }}
    >
      <div
        className="orbit-stage relative flex-1 min-h-0 overflow-hidden rounded-xl"
        onDragStart={(e) => e.preventDefault()}
        onPointerDown={(e) => {
          suppress.current = false;
          if (e.button === 0 && count > 1 && e.isPrimary)
            drag.current = {
              id: e.pointerId,
              x: e.clientX,
              y: e.clientY,
              distance: 0,
            };
        }}
        onPointerMove={move}
        onPointerUp={end}
        onPointerCancel={end}
        onLostPointerCapture={end}
        onClickCapture={(e) => {
          if (suppress.current && e.detail) {
            e.preventDefault();
            e.stopPropagation();
          }
        }}
      >
        {style === "ring" && <Ribbon />}
        {slots.map((slot) => {
          const ordinal = center + slot;
          const cardIndex = wrap(ordinal, count);
          const card = cards[cardIndex];
          const d = ordinal - position;
          const distance = Math.abs(d);
          const front = ordinal === index;
          const transform = transformCard(style, d);
          return (
            <section
              key={ordinal}
              className="orbit-card rounded-2xl"
              aria-hidden={!front}
              data-front={front}
              data-color={cardIndex % 4}
              style={{
                transform,
                zIndex: 10 - Math.round(distance * 4),
                opacity: Math.max(
                  0,
                  1 - distance * 0.18 - distance * distance * 0.09,
                ),
                willChange: isAnimating || fraction !== 0 ? "transform, opacity" : undefined,
              }}
              onClick={() => {
                if (!front) rotate(ordinal - index);
              }}
            >
              {card.wallpaper && <AreaBackground wallpaper={card.wallpaper} />}
              <div className="flex gap-2 items-center px-1 pb-2 shrink-0">
                <Layers3
                  size={16}
                  className="shrink-0 text-[var(--td-accent)]"
                />
                <strong className="truncate text-[0.8125rem]">{card.name}</strong>
                <span className="ml-auto text-[0.6875rem] shrink-0 opacity-65">
                  {card.items.length} 项
                </span>
              </div>
              <div
                className="orbit-items overflow-y-auto min-h-0 flex-1"
                inert={!front}
              >
                <OrbitTiles
                  items={card.items}
                  gridStyle={gridStyle}
                  renderTile={renderTile}
                />
                {!card.items.length && (
                  <div className="text-xs text-center py-4">暂无图标</div>
                )}
              </div>
            </section>
          );
        })}
      </div>
      <div
        className="orbit-footer flex gap-2.5 items-center justify-center mt-1 shrink-0"
        title="支持拖拽、滚轮、点击侧卡或左右方向键切换"
      >
        <button
          type="button"
          disabled={count === 1}
          aria-label="上一个分区"
          className="td-surface-tab p-1 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          onClick={() => rotate(-1)}
        >
          <ChevronLeft size={15} />
        </button>
        <div className="relative min-w-0 flex items-center text-xs font-semibold">
          <span aria-live="polite" className="flex items-center gap-2 min-w-0">
            <span className="truncate">{cards[current].name}</span>
            <span className="shrink-0 tabular-nums">{current + 1} / {count}</span>
          </span>
          {count > 1 && (
            <>
              <span aria-hidden="true" className="ml-1">
                ▾
              </span>
              <select
                className="absolute inset-0 w-full opacity-0 cursor-pointer"
                aria-label="跳转到分区"
                title="跳转到分区"
                value={current}
                onChange={(e) => {
                  const forward = wrap(Number(e.target.value) - current, count);
                  rotate(forward > count / 2 ? forward - count : forward);
                }}
              >
                {cards.map((card, i) => (
                  <option key={card.id} value={i}>
                    {card.name} · {card.items.length} 项
                  </option>
                ))}
              </select>
            </>
          )}
        </div>
        <button
          type="button"
          disabled={count === 1}
          aria-label="下一个分区"
          className="td-surface-tab p-1 rounded-lg cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
          onClick={() => rotate(1)}
        >
          <ChevronRight size={15} />
        </button>
      </div>
    </div>
  );
}
