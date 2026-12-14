// 桌面环境时钟微件：Stitch Alpine Glass 居中纤细数字时钟 + 中文日期，纯装饰层不截获鼠标穿透
import { useEffect, useState } from "react";

interface AmbientClockProps {
  visible: boolean;
  styleMode?: "thin" | "regular";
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

function formatClockParts(now: Date): { time: string; dateLine: string } {
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const weekday = WEEKDAYS_ZH[now.getDay()] ?? "";
  return {
    time: `${hh}:${mm}`,
    dateLine: `${month}月${day}日 ${weekday}`,
  };
}

export function AmbientClock({ visible, styleMode = "thin" }: AmbientClockProps) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    if (!visible) return;
    setNow(new Date());
    // 按 15 秒校准一次，兼顾分钟跳变实时性与极低唤醒功耗
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 15_000);
    return () => window.clearInterval(timer);
  }, [visible]);

  if (!visible) {
    return null;
  }

  const { time, dateLine } = formatClockParts(now);

  return (
    <div
      data-testid="ambient-clock"
      data-clock-style={styleMode}
      aria-hidden="true"
      style={{
        color: "var(--td-text-primary)",
        textShadow: "var(--td-text-shadow)",
      }}
      className="fixed top-5 left-1/2 -translate-x-1/2 z-[15] pointer-events-none select-none text-center"
    >
      <div
        className={`leading-none tracking-[-0.03em] tabular-nums ${
          styleMode === "thin" ? "text-[3.5rem] font-light" : "text-[3.25rem] font-medium"
        }`}
      >
        {time}
      </div>
      <div
        style={{ color: "var(--td-text-secondary)" }}
        className="mt-1.5 text-[0.875rem] font-normal tracking-wide opacity-90"
      >
        {dateLine}
      </div>
    </div>
  );
}
