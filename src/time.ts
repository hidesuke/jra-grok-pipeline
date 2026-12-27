const JST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** JST の暦日。extraDays=1 なら JST の翌日。 */
export function jstDateKey(now = new Date(), extraDays = 0): string {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  shifted.setUTCDate(shifted.getUTCDate() + extraDays);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, "0");
  const day = String(shifted.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

/** JST の時と分。 */
export function jstHourMinute(now = new Date()): { hour: number; minute: number; weekday: number } {
  const shifted = new Date(now.getTime() + JST_OFFSET_MS);
  return {
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    weekday: shifted.getUTCDay(),
  };
}

/** ISO 時刻を日本時間の `YYYY-MM-DDTHH:mm:ss+09:00` にする。 */
export function formatJst(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Tokyo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? "";
  const hour = get("hour") === "24" ? "00" : get("hour");
  return `${get("year")}-${get("month")}-${get("day")}T${hour}:${get("minute")}:${get("second")}+09:00`;
}

export function formatJstNow(now: Date): string {
  return formatJst(now.toISOString()) ?? now.toISOString();
}

export function isYmd(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}
