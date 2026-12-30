// 桌面整理卡：新文件自动整理规则与「临时空间」配置弹层
import { useState } from "react";
import { FolderPlus, Plus, SlidersHorizontal, Trash2 } from "lucide-react";
import type { OrganizerLayout } from "../shared/organizerLayout";
import {
  ensureTempSpaceArea,
  MAX_ORGANIZER_AUTO_RULES,
  ORGANIZER_RULE_KIND_LABELS,
  TEMP_SPACE_AREA_NAME,
  type OrganizerAutoRule,
  type OrganizerAutoSortConfig,
  type OrganizerRuleKind,
} from "../shared/organizerAutoSort";

const RULE_KINDS = Object.keys(ORGANIZER_RULE_KIND_LABELS) as OrganizerRuleKind[];

interface Props {
  layout: OrganizerLayout;
  width: number;
  onSave: (next: OrganizerLayout) => void;
  onClose: () => void;
}

export function OrganizerAutoSortPanel({ layout, width, onSave, onClose }: Props) {
  const [workingLayout, setWorkingLayout] = useState<OrganizerLayout>(layout);
  const initial: OrganizerAutoSortConfig = layout.autoSort ?? {
    enabled: false,
    targetAreaId:
      layout.areas.find((a) => a.name === TEMP_SPACE_AREA_NAME)?.id ??
      layout.areas[0]?.id,
    rules: [],
  };
  const [enabled, setEnabled] = useState(initial.enabled);
  const [targetAreaId, setTargetAreaId] = useState<string>(initial.targetAreaId ?? "");
  const [rules, setRules] = useState<OrganizerAutoRule[]>(initial.rules);

  const hasTempSpace = workingLayout.areas.some(
    (a) => a.name === TEMP_SPACE_AREA_NAME,
  );
  const effectiveTargetId =
    workingLayout.areas.some((a) => a.id === targetAreaId)
      ? targetAreaId
      : (workingLayout.areas.find((a) => a.name === TEMP_SPACE_AREA_NAME)?.id ??
        workingLayout.areas[0]?.id ??
        "");

  const handleCreateTempSpace = () => {
    const ensured = ensureTempSpaceArea(workingLayout, width);
    setWorkingLayout(ensured.layout);
    setTargetAreaId(ensured.areaId);
  };

  const handleAddRule = () => {
    if (rules.length >= MAX_ORGANIZER_AUTO_RULES || !effectiveTargetId) return;
    setRules((prev) => [
      ...prev,
      { kind: "app", keyword: "", areaId: effectiveTargetId },
    ]);
  };

  const handleUpdateRule = (index: number, patch: Partial<OrganizerAutoRule>) => {
    setRules((prev) =>
      prev.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    );
  };

  const handleRemoveRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
  };

  const handleSave = () => {
    const validIds = new Set(workingLayout.areas.map((a) => a.id));
    const cleanedRules = rules
      .filter((r) => validIds.has(r.areaId))
      .slice(0, MAX_ORGANIZER_AUTO_RULES)
      .map((r) => ({ ...r, keyword: r.keyword.trim().slice(0, 60) }));
    const nextConfig: OrganizerAutoSortConfig = {
      enabled,
      ...(effectiveTargetId && validIds.has(effectiveTargetId)
        ? { targetAreaId: effectiveTargetId }
        : {}),
      rules: cleanedRules,
    };
    onSave({ ...workingLayout, autoSort: nextConfig });
    onClose();
  };

  return (
    <section
      role="dialog"
      aria-label="自动整理规则"
      data-hit-region="modal"
      className="organizer-wall-editor absolute inset-0 rounded-xl p-2.5 flex flex-col gap-2 text-xs text-[var(--td-text-primary)]"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <h3 className="flex items-center gap-1.5 font-semibold shrink-0">
        <SlidersHorizontal size={14} />
        新文件自动整理规则
      </h3>

      <div className="flex-1 min-h-0 overflow-y-auto space-y-2.5 pr-0.5">
        <label className="flex items-center justify-between gap-2 py-1 px-2 rounded-lg td-surface-item border td-border-soft cursor-pointer">
          <span className="font-medium">实时整理桌面新图标</span>
          <input
            type="checkbox"
            role="switch"
            aria-label="实时整理桌面新图标"
            className="td-switch"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
          />
        </label>

        <p className="text-[0.6875rem] leading-relaxed text-[var(--td-text-muted)] px-0.5">
          {enabled
            ? "仅整理运行期间新增的桌面入口（忽略下载临时文件），保留文件原位置；按顺序匹配第一条规则。"
            : "当前未开启：你仍可提前配置规则和「临时空间」，开启上方开关后立即生效。"}
        </p>

        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[0.6875rem] text-[var(--td-text-secondary)]">
              未匹配时放入
            </span>
            {!hasTempSpace && (
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[0.6875rem] td-surface-item border td-border-soft hover:opacity-90"
                onClick={handleCreateTempSpace}
              >
                <FolderPlus size={12} />
                新建「{TEMP_SPACE_AREA_NAME}」
              </button>
            )}
          </div>
          {workingLayout.areas.length > 0 ? (
            <select
              aria-label="未匹配时放入"
              value={effectiveTargetId}
              onChange={(e) => setTargetAreaId(e.target.value)}
              className="w-full rounded-lg border td-border-soft td-input-surface px-2 py-1 text-xs text-[var(--td-text-primary)]"
            >
              {workingLayout.areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                </option>
              ))}
            </select>
          ) : (
            <p className="rounded-lg border td-border-soft td-surface-item px-2 py-1.5 text-[0.6875rem] text-[var(--td-text-muted)]">
              当前暂无分区，请先点右上角「新建临时空间」或在画板创建分区。
            </p>
          )}
        </div>

        <div className="space-y-1.5">
          <div className="flex items-center justify-between">
            <span className="text-[0.6875rem] text-[var(--td-text-secondary)]">
              自定义规则（{rules.length}/{MAX_ORGANIZER_AUTO_RULES}）
            </span>
            <button
              type="button"
              disabled={rules.length >= MAX_ORGANIZER_AUTO_RULES || !effectiveTargetId}
              onClick={handleAddRule}
              className="inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[0.6875rem] td-surface-tab disabled:opacity-45"
            >
              <Plus size={12} />
              添加规则
            </button>
          </div>
          {rules.map((rule, index) => (
            <div
              key={`${index}-${rule.areaId}`}
              className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)_auto] gap-1 items-center"
            >
              <select
                aria-label={`规则 ${index + 1} 类型`}
                value={rule.kind}
                onChange={(e) =>
                  handleUpdateRule(index, { kind: e.target.value as OrganizerRuleKind })
                }
                className="rounded-md border td-border-soft td-input-surface px-1 py-1 text-[0.6875rem]"
              >
                {RULE_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {ORGANIZER_RULE_KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
              <input
                type="text"
                aria-label={`规则 ${index + 1} 关键词`}
                maxLength={60}
                value={rule.keyword}
                placeholder="名称包含（可选）"
                onChange={(e) => handleUpdateRule(index, { keyword: e.target.value })}
                className="rounded-md border td-border-soft td-input-surface px-1.5 py-1 text-[0.6875rem]"
              />
              <select
                aria-label={`规则 ${index + 1} 目标分区`}
                value={rule.areaId}
                onChange={(e) => handleUpdateRule(index, { areaId: e.target.value })}
                className="rounded-md border td-border-soft td-input-surface px-1 py-1 text-[0.6875rem]"
              >
                {workingLayout.areas.map((area) => (
                  <option key={area.id} value={area.id}>
                    {area.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                aria-label={`移除规则 ${index + 1}`}
                onClick={() => handleRemoveRule(index)}
                className="p-1 rounded-md text-[var(--td-text-muted)] hover:text-[var(--td-danger)]"
              >
                <Trash2 size={12} />
              </button>
            </div>
          ))}
        </div>
      </div>

      <div className="flex justify-end gap-2 shrink-0">
        <button
          type="button"
          className="td-surface-tab rounded-lg py-1 px-3"
          onClick={onClose}
        >
          取消
        </button>
        <button
          type="button"
          data-active="true"
          className="td-surface-tab rounded-lg py-1 px-3"
          onClick={handleSave}
        >
          保存规则
        </button>
      </div>
    </section>
  );
}
