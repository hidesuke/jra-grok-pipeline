export const GROK_ENABLED_KEY = "grok_enabled";
export const JOCKEY_TRAINER_STATS_KEY = "stats:jockey_trainer:v1";
/** 複勝率計算の β。無いとき、または不正なときは既定値 0.1321 を使う。 */
export const PLACE_RATE_BETA_KEY = "place_rate_beta";

export function ingestKey(date: string): string {
  return `ingest:${date}`;
}

export function dayKey(date: string): string {
  return `day:${date}`;
}

export function entriesKey(raceKey: string): string {
  return `entries:${raceKey}`;
}

export function courseStatsKey(raceKey: string): string {
  return `course_stats:${raceKey}`;
}

export function careerStatsKey(raceKey: string): string {
  return `career_stats:${raceKey}`;
}

export function externalRunsKey(raceKey: string): string {
  return `external_runs:${raceKey}`;
}

export function jobKey(raceKey: string): string {
  return `job:${raceKey}`;
}

export function cardKey(raceKey: string): string {
  return `card:${raceKey}`;
}

export function predictionKey(raceKey: string): string {
  return `prediction:${raceKey}`;
}

export function notionPagesKey(raceKey: string): string {
  return `notion:${raceKey}`;
}

export function promptKey(name: string): string {
  return `prompt:${name}`;
}

export function courseCacheKey(
  promptVersion: string,
  venue: string,
  surface: string,
  distance: number,
  courseSide: string,
): string {
  return `course:${promptVersion}:${venue}:${surface}:${distance}:${courseSide}`;
}

export const COURSE_CACHE_TTL_SECONDS = 90 * 24 * 60 * 60;
