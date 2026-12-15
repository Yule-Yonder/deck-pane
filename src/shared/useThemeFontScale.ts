// 全局字体设置的 React 订阅入口
//
// 磁贴卡片的标题/角标字号与邮件阅读 iframe 的字体都是按 px 算出来的内联样式，
// 不能靠 rem 自动缩放，又必须跟着设置页实时变化，
// 因此这里把主题引擎里的「当前缩放 + 当前字体族」做成可订阅来源。
import { useEffect, useState } from "react";
import {
  getAppliedAppearance,
  getAppliedFontFamily,
  getAppliedFontScale,
  subscribeAppliedAppearance,
  subscribeAppliedFontScale,
} from "./themeEngine";
import type { ResolvedThemeAppearance } from "./themeEngine";

/** 读取并订阅当前生效的全局字号缩放（未注入过时为 1） */
export function useThemeFontScale(): number {
  const [scale, setScale] = useState<number>(() => getAppliedFontScale());

  useEffect(() => {
    const sync = () => setScale(getAppliedFontScale());
    // 订阅前先同步一次：组件可能在 applyThemeTokens 之后才挂载
    sync();
    return subscribeAppliedFontScale(sync);
  }, []);

  return scale;
}

/** 读取并订阅当前生效的字体族栈 + 字号缩放（供 iframe 等独立文档使用） */
export function useThemeFontSettings(): {
  fontFamily: string;
  fontScale: number;
} {
  const [value, setValue] = useState(() => ({
    fontFamily: getAppliedFontFamily(),
    fontScale: getAppliedFontScale(),
  }));

  useEffect(() => {
    const sync = () =>
      setValue({
        fontFamily: getAppliedFontFamily(),
        fontScale: getAppliedFontScale(),
      });
    sync();
    return subscribeAppliedFontScale(sync);
  }, []);

  return value;
}

/** 读取并订阅当前生效的 Theme Pack v2 外观规范 */
export function useThemeAppearance(): ResolvedThemeAppearance {
  const [appearance, setAppearance] = useState<ResolvedThemeAppearance>(() =>
    getAppliedAppearance(),
  );

  useEffect(() => {
    const sync = () => setAppearance(getAppliedAppearance());
    sync();
    return subscribeAppliedAppearance(sync);
  }, []);

  return appearance;
}
