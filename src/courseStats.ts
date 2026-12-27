import { cellNumber, cellString, type RowObject } from "./bashira.ts";

export interface CourseCount {
  horse_name: string;
  same_course: number[];
  related_course: number[];
  same_venue: number[];
}

/** 通算戦績。get_stats の 1着・2着・3着・4着以下と、有効走の数。 */
export interface CareerCount {
  horse_name: string;
  starts: number | null;
  record: number[];
}

function isCountTuple(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 6 && value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0);
}

export function parseCourseStats(value: unknown): CourseCount[] {
  if (!Array.isArray(value)) return [];
  const out: CourseCount[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.horse_name !== "string" || !row.horse_name.trim()) continue;
    if (!isCountTuple(row.same_course) || !isCountTuple(row.related_course) || !isCountTuple(row.same_venue)) continue;
    out.push({
      horse_name: row.horse_name,
      same_course: row.same_course,
      related_course: row.related_course,
      same_venue: row.same_venue,
    });
  }
  return out;
}

export function formatCourseCount(label: string, counts: number[]): string {
  return `**${label}:** (${counts.join(",")})`;
}

function isCareerRecord(value: unknown): value is number[] {
  return Array.isArray(value) && value.length === 4 && value.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0);
}

/** 無い・壊れている要素は捨てる。呼び出し側は落ちない。 */
export function parseCareerStats(value: unknown): CareerCount[] {
  if (!Array.isArray(value)) return [];
  const out: CareerCount[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    if (typeof row.horse_name !== "string" || !row.horse_name.trim()) continue;
    if (!isCareerRecord(row.record)) continue;
    const starts = typeof row.starts === "number" && Number.isFinite(row.starts) ? row.starts : null;
    out.push({ horse_name: row.horse_name, starts, record: row.record });
  }
  return out;
}

export function formatCareerCount(item: CareerCount): string {
  const starts = item.starts == null ? "" : ` / 出走${item.starts}`;
  return `${item.record.join("-")}${starts}`;
}

export function horseNameOf(row: RowObject): string {
  return cellString(row, "horse_name") ?? "";
}

export function horseNumberOf(row: RowObject): number | null {
  return cellNumber(row, "horse_number");
}
