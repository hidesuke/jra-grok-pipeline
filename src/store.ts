import type { BashiraTable } from "./bashira.ts";
import type { CourseCount } from "./courseStats.ts";
import type { JockeyTrainerStatsDoc } from "./raceCard.ts";
import {
  COURSE_CACHE_TTL_SECONDS,
  GROK_ENABLED_KEY,
  JOCKEY_TRAINER_STATS_KEY,
  cardKey,
  courseCacheKey,
  courseStatsKey,
  dayKey,
  entriesKey,
  ingestKey,
  jobKey,
  predictionKey,
  promptKey,
} from "./kvKeys.ts";

export type JobStatus = "queued" | "dispatched" | "completed" | "failed";

export interface JobRecord {
  race_key: string;
  date: string;
  status: JobStatus;
  attempts: number;
  dispatched_at: string | null;
  completed_at: string | null;
  last_error: string | null;
  /** grok_enabled が古く false と読めたときの積み直し回数。 */
  disabled_retries?: number;
  /** 手動実行の世代。POST /run のたびに増やす。 */
  generation?: number;
}

export interface DayRecord {
  date: string;
  race_keys: string[];
  ingested_at: string;
  source: string;
}

export interface PromptRecord {
  name: string;
  version: string;
  body: string;
  updated_at: string;
}

export interface CourseCacheRecord {
  key: string;
  text: string;
  prompt_version: string;
  venue: string;
  surface: string;
  distance: number;
  course_side: string;
  saved_at: string;
}

export interface PredictionRecord {
  race_key: string;
  markdown: string;
  bets: number[];
  facts: unknown;
  prompt_version: string;
  model: string;
  received_at: string;
  notion_written: boolean;
  notion_mode?: "updated" | "created" | null;
  race_name?: string;
  confidence?: string;
  upset?: string;
  index_distribution?: string;
}

export async function readGrokEnabled(kv: KVNamespace): Promise<boolean> {
  const raw = await kv.get(GROK_ENABLED_KEY);
  return raw === "1" || raw === "true";
}

/**
 * KV は結果整合なので、false のときだけ少し待って読み直す。
 * 本当に無効なら、待ちのあとでも false のまま。
 */
export async function readGrokEnabledStable(kv: KVNamespace): Promise<boolean> {
  for (let attempt = 0; attempt < 3; attempt++) {
    if (await readGrokEnabled(kv)) return true;
    if (attempt < 2) await new Promise((resolve) => setTimeout(resolve, 400));
  }
  return false;
}

export async function writeGrokEnabled(kv: KVNamespace, enabled: boolean): Promise<void> {
  await kv.put(GROK_ENABLED_KEY, enabled ? "1" : "0");
}

export async function readJson<T>(kv: KVNamespace, key: string): Promise<T | null> {
  const raw = await kv.get(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function writeJson(kv: KVNamespace, key: string, value: unknown, ttl?: number): Promise<void> {
  await kv.put(key, JSON.stringify(value), ttl ? { expirationTtl: ttl } : undefined);
}

export async function readPrompt(kv: KVNamespace, name: string): Promise<PromptRecord | null> {
  return readJson<PromptRecord>(kv, promptKey(name));
}

export async function readCourseCache(
  kv: KVNamespace,
  promptVersion: string,
  venue: string,
  surface: string,
  distance: number,
  courseSide: string,
): Promise<CourseCacheRecord | null> {
  return readJson<CourseCacheRecord>(kv, courseCacheKey(promptVersion, venue, surface, distance, courseSide));
}

export async function writeCourseCache(kv: KVNamespace, record: CourseCacheRecord): Promise<void> {
  await kv.put(record.key, JSON.stringify(record), { expirationTtl: COURSE_CACHE_TTL_SECONDS });
}

export async function readJockeyTrainerStats(kv: KVNamespace): Promise<JockeyTrainerStatsDoc | null> {
  return readJson<JockeyTrainerStatsDoc>(kv, JOCKEY_TRAINER_STATS_KEY);
}

export {
  cardKey,
  courseStatsKey,
  dayKey,
  entriesKey,
  ingestKey,
  jobKey,
  predictionKey,
};
export type { BashiraTable, CourseCount };
