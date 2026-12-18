import { useMemo, useState } from "react";
import { Sparkles } from "lucide-react";
import type { DesktopShortcut } from "../shared/ipc";
import type { OrganizerLayout } from "../shared/organizerLayout";
import { applySuggestions, suggestGroups } from "../shared/organizerSuggestions";

export function OrganizerRecommendations({
  layout,
  items,
  width,
  tileHeight,
  onApply,
  onClose,
}: {
  layout: OrganizerLayout;
  items: DesktopShortcut[];
  width: number;
  tileHeight: number;
  onApply: (layout: OrganizerLayout) => void;
  onClose: () => void;
}) {
  const defaults = layout.areas.filter((a) => a.id.startsWith("default-"));
  const [include, setInclude] = useState(() => defaults.every((a) => a.seeded && !a.wallpaper));
  const [excluded, setExcluded] = useState<string[]>([]);
  const groups = useMemo(() => suggestGroups(layout, items, include), [layout, items, include]);
  const selected = groups.filter((group) => !excluded.includes(group.name));
  return (
    <section
      role="dialog"
      aria-label="智能分组"
      data-hit-region="modal"
      className="organizer-wall-editor absolute inset-0 rounded-xl p-2 flex flex-col gap-2 text-xs"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h3 className="flex items-center gap-1.5 font-semibold">
        <Sparkles size={15} />
        智能分组
        <span className="ml-auto text-[0.6875rem] font-normal text-[var(--td-text-muted)]">
          已选 {selected.length} 组
        </span>
      </h3>
      <div className="flex-1 min-h-0 overflow-y-auto space-y-1.5">
        <p className="text-[0.6875rem] text-[var(--td-text-muted)]">
          按名称和文件类型整理未分区项目。保留手绘分区，不移动原文件。
        </p>
        {!!defaults.length && (
          <label className="flex items-start gap-1.5 py-1">
            <input
              type="checkbox"
              checked={include}
              onChange={(e) => setInclude(e.target.checked)}
            />
            <span>同时从原分类移出所选项目（{defaults.map((a) => a.name).join("、")}）</span>
          </label>
        )}
        {groups.map((group) => (
          <label
            key={group.name}
            className="flex gap-2 p-2 items-start rounded-lg td-surface-hover cursor-pointer"
          >
            <input
              className="mt-0.5"
              type="checkbox"
              checked={!excluded.includes(group.name)}
              onChange={(e) =>
                setExcluded(
                  e.target.checked
                    ? excluded.filter((n) => n !== group.name)
                    : [...excluded, group.name],
                )
              }
            />
            <span className="flex-1 min-w-0 break-words">
              <strong>{group.name}</strong>
              <span className="block text-[0.6875rem] text-[var(--td-text-muted)] mt-0.5">
                {group.items.map((item) => item.name).join("、")}
              </span>
            </span>
            <span className="text-[var(--td-text-muted)]">{group.items.length} 项</span>
          </label>
        ))}
        {!groups.length && <p className="text-center py-4">暂无可自动布局的项目</p>}
      </div>
      <div className="flex justify-end gap-2 shrink-0">
        <button
          autoFocus
          type="button"
          className="td-surface-tab rounded-lg py-1 px-3"
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          data-active="true"
          className="td-surface-tab rounded-lg py-1 px-3 disabled:opacity-50"
          disabled={!selected.length}
          onClick={() => onApply(applySuggestions(layout, selected, width, tileHeight))}
        >
          生成分区
        </button>
      </div>
    </section>
  );
}
