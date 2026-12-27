// 通用容器卡片「按类型拆分」与「卡片合并」确认弹窗（遵守 --td-* 令牌与低内存规范）
import { useEffect, useMemo, useState } from "react";
import {
  groupItemsByType,
  mergeUniqueCardItems,
} from "../shared/containerCardHelpers";
import type { CardInstance, EntryType } from "../shared/types";
import { ModalPortal } from "./ModalPortal";

interface SplitProps {
  card: CardInstance;
  onClose: () => void;
  onConfirm: (selectedTypes: EntryType[], removeOriginalWhenEmpty: boolean) => void;
}

/** 按条目类型拆分为多个通用卡片确认弹窗 */
export function SplitContainerModal({ card, onClose, onConfirm }: SplitProps) {
  const groups = useMemo(() => groupItemsByType(card.items), [card.items]);
  const [selected, setSelected] = useState<string[]>(() =>
    groups.map((g) => g.type),
  );
  const [removeOriginal, setRemoveOriginal] = useState(true);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggleType = (type: EntryType) => {
    setSelected((prev) =>
      prev.includes(type) ? prev.filter((t) => t !== type) : [...prev, type],
    );
  };

  const allSelected = selected.length === groups.length;

  return (
    <ModalPortal>
      <div
        data-hit-region="modal"
        onClick={onClose}
        className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="按类型拆分通用卡片"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">按类型拆分「{card.title}」</h3>
            <button
              type="button"
              aria-label="关闭拆分弹窗"
              onClick={onClose}
              className="w-6 h-6 rounded-lg hover:td-surface-hover"
            >
              ×
            </button>
          </div>

          <p className="text-[11px] text-[var(--td-text-muted)]">
            勾选要拆出的条目类型，每个类型将新建一张通用卡片并自动寻找空位排布。
          </p>

          <div className="space-y-1.5 max-h-56 overflow-y-auto pr-0.5">
            {groups.map((group) => {
              const checked = selected.includes(group.type);
              return (
                <label
                  key={group.type}
                  className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border td-border-soft td-surface-item cursor-pointer hover:td-surface-hover"
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleType(group.type)}
                      className="accent-[var(--td-accent)]"
                    />
                    <span className="font-medium truncate">
                      {card.title} · {group.label}
                    </span>
                  </span>
                  <span className="text-[11px] text-[var(--td-text-muted)] shrink-0">
                    {group.items.length} 项
                  </span>
                </label>
              );
            })}
          </div>

          {allSelected && (
            <label className="flex items-center gap-2 text-[11px] text-[var(--td-text-muted)] cursor-pointer">
              <input
                type="checkbox"
                checked={removeOriginal}
                onChange={(e) => setRemoveOriginal(e.target.checked)}
                className="accent-[var(--td-accent)]"
              />
              <span>原卡片全部拆空后自动移除原卡片</span>
            </label>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg td-surface-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={selected.length === 0}
              onClick={() =>
                onConfirm(selected as EntryType[], allSelected && removeOriginal)
              }
              className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white font-medium hover:brightness-110 disabled:opacity-40"
            >
              拆分（{selected.length} 张）
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}

interface MergeProps {
  targetCard: CardInstance;
  candidates: CardInstance[];
  initialSourceIds?: string[];
  onClose: () => void;
  onConfirm: (sourceCardIds: string[], keepSources: boolean) => void;
}

/** 通用卡片合并确认弹窗（按 id 与规范化路径/URL 去重，保留同名异路径项并提示） */
export function MergeContainerModal({
  targetCard,
  candidates,
  initialSourceIds = [],
  onClose,
  onConfirm,
}: MergeProps) {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    initialSourceIds.filter((id) => candidates.some((c) => c.id === id)),
  );
  const [keepSources, setKeepSources] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const toggleSource = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  const preview = useMemo(() => {
    const incoming = candidates
      .filter((c) => selectedIds.includes(c.id))
      .flatMap((c) => c.items);
    return mergeUniqueCardItems(targetCard.items, incoming);
  }, [candidates, selectedIds, targetCard.items]);

  return (
    <ModalPortal>
      <div
        data-hit-region="modal"
        onClick={onClose}
        className="fixed inset-0 z-50 flex items-center justify-center td-backdrop p-4"
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="合并通用卡片"
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-2xl border td-border-soft td-modal-surface shadow-2xl p-4 space-y-3 text-xs text-[var(--td-text-primary)]"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold">合并到「{targetCard.title}」</h3>
            <button
              type="button"
              aria-label="关闭合并弹窗"
              onClick={onClose}
              className="w-6 h-6 rounded-lg hover:td-surface-hover"
            >
              ×
            </button>
          </div>

          {candidates.length === 0 ? (
            <div className="py-6 text-center text-[11px] text-[var(--td-text-muted)]">
              当前没有其他可合并的通用卡片
            </div>
          ) : (
            <>
              <div className="space-y-1.5 max-h-48 overflow-y-auto pr-0.5">
                {candidates.map((candidate) => (
                  <label
                    key={candidate.id}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl border td-border-soft td-surface-item cursor-pointer hover:td-surface-hover"
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <input
                        type="checkbox"
                        checked={selectedIds.includes(candidate.id)}
                        onChange={() => toggleSource(candidate.id)}
                        className="accent-[var(--td-accent)]"
                      />
                      <span className="font-medium truncate">{candidate.title}</span>
                    </span>
                    <span className="text-[11px] text-[var(--td-text-muted)] shrink-0">
                      {candidate.items.length} 项
                    </span>
                  </label>
                ))}
              </div>

              {selectedIds.length > 0 && (
                <div className="px-3 py-2 rounded-xl border td-border-soft td-surface-item space-y-1 text-[11px] text-[var(--td-text-muted)]">
                  <div>
                    将新增 <strong className="text-[var(--td-text-primary)]">{preview.addedCount}</strong> 项，
                    自动去重 <strong className="text-[var(--td-text-primary)]">{preview.skippedDuplicates}</strong> 项。
                  </div>
                  {preview.sameTitleConflicts.length > 0 && (
                    <div className="text-amber-700">
                      发现同名但路径不同的条目（将全部保留）：
                      {preview.sameTitleConflicts.slice(0, 3).join("、")}
                      {preview.sameTitleConflicts.length > 3 ? " 等" : ""}
                    </div>
                  )}
                </div>
              )}

              <label className="flex items-center gap-2 text-[11px] text-[var(--td-text-muted)] cursor-pointer">
                <input
                  type="checkbox"
                  checked={keepSources}
                  onChange={(e) => setKeepSources(e.target.checked)}
                  className="accent-[var(--td-accent)]"
                />
                <span>保留原卡片（仅复制不重复条目）</span>
              </label>
            </>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg td-surface-hover"
            >
              取消
            </button>
            <button
              type="button"
              disabled={selectedIds.length === 0}
              onClick={() => onConfirm(selectedIds, keepSources)}
              className="px-3 py-1.5 rounded-lg bg-[var(--td-accent)] text-white font-medium hover:brightness-110 disabled:opacity-40"
            >
              确认合并
            </button>
          </div>
        </div>
      </div>
    </ModalPortal>
  );
}
