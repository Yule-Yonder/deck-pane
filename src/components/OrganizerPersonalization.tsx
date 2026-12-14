import { useState } from "react";
import { Box, FolderTree, LayoutDashboard, PanelsTopLeft, SlidersHorizontal, X } from "lucide-react";
import { ORBIT_STYLES, type OrbitStyle } from "../shared/organizerLayout";
import "./OrganizerPersonalization.css";

type Mode = "auto" | "custom" | "orbit";

interface Props {
  mode: Mode;
  style: OrbitStyle;
  onApply: (mode: Mode, style: OrbitStyle) => void;
  onClose: () => void;
}

export function OrganizerPersonalization({ mode, style, onApply, onClose }: Props) {
  // 在面板内保留草稿，避免仅预览平铺选项就触发自动分区和布局快照。
  const [custom, setCustom] = useState(mode !== "auto");
  const [orbit, setOrbit] = useState(mode === "orbit");
  const [selected, setSelected] = useState(style);
  const nextMode = !custom ? "auto" : orbit ? "orbit" : "custom";

  return (
    <div
      className="organizer-options absolute inset-0 grid place-items-center rounded-xl"
      data-hit-region="modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <section
        role="dialog"
        aria-label="个性化"
        aria-modal="true"
        className="flex flex-col max-h-full min-h-0 rounded-2xl text-xs overflow-hidden"
        onKeyDown={(e) => {
          if (e.key === "Tab") {
            const buttons = e.currentTarget.querySelectorAll("button");
            const first = buttons[0];
            const last = buttons[buttons.length - 1];
            if (e.target === (e.shiftKey ? first : last)) {
              e.preventDefault();
              (e.shiftKey ? last : first).focus();
            }
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            e.preventDefault();
            onClose();
          }
        }}
      >
        <header className="flex items-center gap-2">
          <SlidersHorizontal size={15} aria-hidden="true" />
          <strong className="text-sm">个性化</strong>
          <button type="button" aria-label="关闭个性化" className="ml-auto p-1 rounded-lg td-surface-hover" onClick={onClose}>
            <X size={15} />
          </button>
        </header>
        <div className="organizer-choices grid min-h-0 overflow-y-auto overscroll-contain gap-3 px-3 pb-3">
          <fieldset>
            <legend>展示方式</legend>
            <div className="grid grid-cols-2 gap-2">
              <button type="button" autoFocus={!custom} aria-pressed={!custom} onClick={() => setCustom(false)}>
                <FolderTree size={16} />分类展示
              </button>
              <button type="button" autoFocus={custom} aria-pressed={custom} onClick={() => setCustom(true)}>
                <LayoutDashboard size={16} />自定义卡片展示
              </button>
            </div>
          </fieldset>
          {custom && (
            <fieldset>
              <legend>显示效果</legend>
              <div className="grid grid-cols-2 gap-2">
                <button type="button" aria-pressed={!orbit} onClick={() => setOrbit(false)}>
                  <PanelsTopLeft size={16} />卡片平铺
                </button>
                <button type="button" aria-pressed={orbit} onClick={() => setOrbit(true)}>
                  <Box size={16} />3D
                </button>
              </div>
            </fieldset>
          )}
          {custom && orbit && (
            <fieldset>
              <legend>3D 样式</legend>
              <div className="grid grid-cols-3 gap-2">
                {(Object.keys(ORBIT_STYLES) as OrbitStyle[]).map((key) => (
                  <button
                    type="button"
                    key={key}
                    data-preview={key}
                    aria-pressed={selected === key}
                    onClick={() => setSelected(key)}
                  >
                    <span aria-hidden="true"><i /></span>
                    {ORBIT_STYLES[key]}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </div>
        <footer className="flex justify-end gap-2">
          <button type="button" className="td-surface-tab rounded-lg px-3 py-1.5" onClick={onClose}>取消</button>
          <button
            type="button"
            className="td-surface-tab rounded-lg px-4 py-1.5"
            data-active="true"
            onClick={() => onApply(nextMode, selected)}
          >
            应用
          </button>
        </footer>
      </section>
    </div>
  );
}
