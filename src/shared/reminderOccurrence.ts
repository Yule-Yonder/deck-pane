// 提醒「触发点」选取：胶囊与卡片动作必须打到同一个 occurrence_at 上。
//
// 背景（真机 bug）：调度器把 fired 事件写在 occurrence_at = 真实触发点（可能是
// "2026-12-11T10:10:00+08:00" 这种带本机时区偏移的串，也可能是前端写入的 ISO Z 串）。
// done / skip / snooze 通过 (reminder_id, occurrence_at, action) 归并，因此动作必须携带
// **同一个字符串**，否则事件落在另一个时间点上，前端 pending 过滤仍认为这条未处理，
// 用户看到的就是"按钮点了没反应"。
//
// 规则：优先打最近一个「已触发但未处理」的触发点；没有则打下次触发点；都没有才用当前时间。

import type { ReminderView } from "./ipc";

type Occurrence = ReminderView["occurrences"][number];

const HANDLED_STATES = new Set(["done", "skipped", "snoozed"]);

/** 已经处理过的触发点（字符串原样比较，不做时间解析——格式不同就代表不同触发点） */
export function handledOccurrenceAts(item: ReminderView): Set<string> {
  return new Set(
    item.occurrences
      .filter((occurrence) => HANDLED_STATES.has(occurrence.state))
      .map((occurrence) => occurrence.at),
  );
}

/** 已触发但尚无 done / skip / snooze 的触发点，按时间升序 */
export function unhandledFiredOccurrences(item: ReminderView): Occurrence[] {
  const handled = handledOccurrenceAts(item);
  return item.occurrences.filter(
    (occurrence) => occurrence.state === "fired" && !handled.has(occurrence.at),
  );
}

/**
 * 动作应该携带的 occurrence_at。
 *
 * - 有未处理的已触发点：取最近一个（与界面「已到点 HH:MM」显示的完全是同一个串）
 * - 否则取 nextFireAt（提前 10 分钟内就点了完成/跳过的情况）
 * - 都没有：用当前时间，保证动作仍然能落地
 */
export function actionOccurrenceAt(
  item: ReminderView,
  nowIso: string = new Date().toISOString(),
): string {
  const fired = unhandledFiredOccurrences(item);
  if (fired.length > 0) {
    return fired[fired.length - 1].at;
  }
  if (item.nextFireAt) {
    return item.nextFireAt;
  }
  return nowIso;
}

/** 最近一次「稍后」的目标时间（仍在未来时才返回），用于给用户可见反馈 */
export function activeSnoozeUntil(
  item: ReminderView,
  nowMs: number = Date.now(),
): string | null {
  const snoozed = item.occurrences.filter(
    (occurrence) => occurrence.state === "snoozed" && occurrence.snoozeUntil,
  );
  const latest = snoozed[snoozed.length - 1];
  if (!latest?.snoozeUntil) return null;
  const at = Date.parse(latest.snoozeUntil);
  if (!Number.isFinite(at) || at <= nowMs) return null;
  return latest.snoozeUntil;
}

/** 计算本地自然日差值（target 早于 now 返回正整数天：昨天=1，前天=2） */
export function localDayDiffFromNow(target: Date, now: Date = new Date()): number {
  const targetDay = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime();
  const nowDay = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  return Math.round((nowDay - targetDay) / 86_400_000);
}

/** 判断一条提醒在胶囊中是否属于「已逾期」（仅对已触发未处理且早于今天的条目成立） */
export function isReminderOverdue(
  item: ReminderView,
  now: Date = new Date(),
): boolean {
  if (activeSnoozeUntil(item, now.getTime())) {
    return false;
  }
  const fired = unhandledFiredOccurrences(item);
  if (fired.length === 0) {
    return false;
  }
  const at = new Date(fired[fired.length - 1].at);
  if (Number.isNaN(at.getTime())) {
    return false;
  }
  return localDayDiffFromNow(at, now) >= 1;
}

/** 格式化提醒时间文案：保留日期与逾期天数，避免把昨天未处理的提醒误看成今天 */
export function formatReminderTimeLabel(
  item: ReminderView,
  now: Date = new Date(),
): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  // 稍后提醒：先给出"已稍后 → HH:MM"的可见反馈，否则用户会以为按钮没生效
  const snoozeUntil = activeSnoozeUntil(item, now.getTime());
  if (snoozeUntil) {
    const at = new Date(snoozeUntil);
    if (!Number.isNaN(at.getTime())) {
      const diff = localDayDiffFromNow(at, now);
      if (diff === 0) {
        return `已稍后 ${pad(at.getHours())}:${pad(at.getMinutes())}`;
      }
      return `已稍后 ${at.getMonth() + 1}/${at.getDate()} ${pad(at.getHours())}:${pad(at.getMinutes())}`;
    }
  }
  const fired = unhandledFiredOccurrences(item);
  if (fired.length > 0) {
    const at = new Date(fired[fired.length - 1].at);
    if (!Number.isNaN(at.getTime())) {
      const hhmm = `${pad(at.getHours())}:${pad(at.getMinutes())}`;
      const diff = localDayDiffFromNow(at, now);
      if (diff <= 0) {
        return `已到点 ${hhmm}`;
      }
      if (diff === 1) {
        return `昨天 ${hhmm} · 已逾期`;
      }
      return `${at.getMonth() + 1}/${at.getDate()} ${hhmm} · 逾期 ${diff} 天`;
    }
  }
  const next = item.nextFireAt ? new Date(item.nextFireAt) : null;
  if (!next || Number.isNaN(next.getTime())) {
    return item.kind === "recurring" ? "周期提醒" : "待提醒";
  }
  return `${next.getMonth() + 1}/${next.getDate()} ${pad(next.getHours())}:${pad(next.getMinutes())}`;
}
