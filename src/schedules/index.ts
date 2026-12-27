import { SCHEDULE_2026 } from "./2026.ts";
import { SCHEDULE_2027 } from "./2027.ts";
import type { ScheduleItem, YearSchedule } from "./types.ts";

export type { ScheduleItem, YearSchedule };

/**
 * 年ごとの開催表。動かす日の判断にだけ使う。
 * 対象レースは BASHIRA のレース一覧どおりに決める。
 */
const SCHEDULES_BY_YEAR: Record<number, YearSchedule> = {
  2026: SCHEDULE_2026,
  2027: SCHEDULE_2027,
};

export function getSchedulesForDate(dateKey: string): ScheduleItem[] | undefined {
  const year = Number(dateKey.slice(0, 4));
  if (!Number.isFinite(year)) return undefined;
  return SCHEDULES_BY_YEAR[year]?.[dateKey];
}

export function isMeetingDate(dateKey: string): boolean {
  const items = getSchedulesForDate(dateKey);
  return Boolean(items && items.length > 0);
}

function parseDateKey(dateKey: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return null;
  }
  return date;
}

export function addDaysToDateKey(dateKey: string, days: number): string | null {
  const date = parseDateKey(dateKey);
  if (!date) return null;
  date.setUTCDate(date.getUTCDate() + days);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** 0=日 … 6=土。JST の暦日として解釈する。 */
export function weekdayUtc(dateKey: string): number | null {
  const date = parseDateKey(dateKey);
  return date ? date.getUTCDay() : null;
}

/**
 * 変則開催か。開催日の前日が金曜・土曜以外なら true。
 * 例: 2027-01-04（月）の前日は日曜なので変則。
 */
export function isIrregularMeeting(raceDate: string): boolean {
  if (!isMeetingDate(raceDate)) return false;
  const previous = addDaysToDateKey(raceDate, -1);
  if (!previous) return false;
  const weekday = weekdayUtc(previous);
  return weekday !== 5 && weekday !== 6;
}
