import { cellNumber, cellString, isBashiraTable, tableToObjects, type BashiraTable } from "./bashira.ts";
import { parseCareerStats, parseCourseStats } from "./courseStats.ts";
import { parseExternalRuns, type ExternalHorse } from "./externalRuns.ts";
import type { Env } from "./env.ts";
import { loadBabaSummary } from "./babaRoute.ts";
import { careerStatsKey, courseCacheKey, courseStatsKey, dayKey, entriesKey, externalRunsKey, ingestKey, jobKey, notionPagesKey, predictionKey, cardKey } from "./kvKeys.ts";
import { NotionApiWriter, notionConfigured, predictionPageUrl, type NotionPageIds, type NotionWriteMode } from "./notion.ts";
import { predictionMarkdownProblem } from "./notionMarkdown.ts";
import { annotatePredictionMarkdown } from "./placeRate.ts";
import { postGrokWebhook, postNotify, raceFailedPayload } from "./notify.ts";
import { buildFactMarkdown, buildRaceCard, type JockeyTrainerStatsDoc } from "./raceCard.ts";
import { parseRaceKey, raceKeyOf, venueCodeOf, venueNameOf } from "./raceKey.ts";
import {
  readCourseCache,
  readGrokEnabled,
  readGrokEnabledStable,
  readJockeyTrainerStats,
  readJson,
  readPrompt,
  writeCourseCache,
  writeJson,
  type CourseCacheRecord,
  type DayRecord,
  type JobRecord,
  type PredictionRecord,
  type PromptRecord,
} from "./store.ts";
import { isYmd } from "./time.ts";

export interface IngestBody {
  date: string;
  source?: string;
  force?: boolean;
  races: BashiraTable;
  entries: Record<string, BashiraTable>;
  course_stats?: Record<string, unknown>;
  career_stats?: Record<string, unknown>;
  external_runs?: Record<string, unknown>;
  jockey_trainer_stats?: JockeyTrainerStatsDoc;
}

function freshQueuedJob(raceKey: string, date: string): JobRecord {
  return {
    race_key: raceKey,
    date,
    status: "queued",
    attempts: 0,
    dispatched_at: null,
    completed_at: null,
    last_error: null,
  };
}

function shouldSkipExistingJob(job: JobRecord | null, force: boolean): boolean {
  if (force || !job) return false;
  return job.status === "dispatched" || job.status === "completed" || job.status === "failed";
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function timeoutSeconds(env: Env): number {
  const value = Number(env.PREDICTION_TIMEOUT_SECONDS ?? "900");
  return Number.isFinite(value) && value >= 60 ? value : 900;
}

function maxAttempts(env: Env): number {
  const value = Number(env.PREDICTION_MAX_ATTEMPTS ?? "3");
  return Number.isInteger(value) && value >= 1 ? value : 3;
}

function coursePromptName(env: Env): string {
  return env.COURSE_PROMPT_NAME?.trim() || "course_system";
}

export function predictionPromptName(env: Env): string {
  return env.PREDICTION_PROMPT_NAME?.trim() || "primary";
}

async function readBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return null;
  return JSON.parse(text) as unknown;
}

export async function handleIngest(req: Request, env: Env): Promise<Response> {
  let parsed: unknown;
  try {
    parsed = await readBody(req);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!parsed || typeof parsed !== "object") return json({ error: "invalid_body" }, 400);
  const body = parsed as IngestBody;
  if (!isYmd(body.date)) return json({ error: "invalid_date" }, 400);
  if (!isBashiraTable(body.races)) return json({ error: "invalid_races" }, 400);
  if (!body.entries || typeof body.entries !== "object") return json({ error: "invalid_entries" }, 400);
  const force = body.force === true;

  const raceRows = tableToObjects(body.races).filter((row) => cellString(row, "race_status") !== "canceled");
  const raceKeys: string[] = [];
  const enqueueKeys: string[] = [];
  const skippedExisting: string[] = [];
  for (const row of raceRows) {
    const date = cellString(row, "race_meeting_date");
    const track = cellString(row, "race_track");
    const raceNo = cellNumber(row, "race_number");
    const venue = track ? venueCodeOf(track) : null;
    if (!date || date !== body.date || !venue || raceNo == null) continue;
    const raceKey = cellString(row, "race_id") ?? raceKeyOf(date, venue, raceNo);
    const entries = body.entries[raceKey];
    if (!isBashiraTable(entries)) {
      return json({ error: "missing_entries", race_key: raceKey }, 400);
    }
    raceKeys.push(raceKey);
    await writeJson(env.PIPELINE_KV, entriesKey(raceKey), entries);
    const stats = parseCourseStats(body.course_stats?.[raceKey]);
    await writeJson(env.PIPELINE_KV, courseStatsKey(raceKey), stats);
    const career = parseCareerStats(body.career_stats?.[raceKey]);
    await writeJson(env.PIPELINE_KV, careerStatsKey(raceKey), career);
    const external = parseExternalRuns(body.external_runs?.[raceKey]);
    await writeJson(env.PIPELINE_KV, externalRunsKey(raceKey), external);

    const existing = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
    if (shouldSkipExistingJob(existing, force)) {
      skippedExisting.push(raceKey);
      continue;
    }
    if (!force && existing?.status === "queued") {
      if (existing.last_error === "grok_disabled") {
        existing.last_error = null;
        await writeJson(env.PIPELINE_KV, jobKey(raceKey), existing);
      }
    } else {
      await writeJson(env.PIPELINE_KV, jobKey(raceKey), freshQueuedJob(raceKey, body.date));
    }
    enqueueKeys.push(raceKey);
  }

  if (raceKeys.length === 0) return json({ error: "no_races" }, 400);

  const ingestedAt = new Date().toISOString();
  const day: DayRecord = {
    date: body.date,
    race_keys: raceKeys,
    ingested_at: ingestedAt,
    source: body.source?.trim() || "ingest",
  };
  await writeJson(env.PIPELINE_KV, ingestKey(body.date), { ingested_at: ingestedAt, race_count: raceKeys.length });
  await writeJson(env.PIPELINE_KV, dayKey(body.date), day);
  await writeJson(env.PIPELINE_KV, `races:${body.date}`, body.races);
  if (body.jockey_trainer_stats) {
    await writeJson(env.PIPELINE_KV, `stats:jockey_trainer:day:${body.date}`, body.jockey_trainer_stats);
  }

  const enabled = await readGrokEnabledStable(env.PIPELINE_KV);
  if (enabled) {
    if (enqueueKeys.length > 0) {
      await env.RACE_QUEUE.sendBatch(enqueueKeys.map((race_key) => ({ body: { race_key } })));
    }
  } else {
    for (const raceKey of enqueueKeys) {
      const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
      if (!job) continue;
      job.last_error = "grok_disabled";
      await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
    }
  }

  return json({
    ok: true,
    date: body.date,
    race_keys: raceKeys,
    enqueued: enabled ? enqueueKeys.length : 0,
    skipped_existing: skippedExisting,
    grok_enabled: enabled,
  });
}

export async function handleRaces(req: Request, env: Env): Promise<Response> {
  const date = new URL(req.url).searchParams.get("date") ?? "";
  if (!isYmd(date)) return json({ error: "invalid_date" }, 400);
  const day = await readJson<DayRecord>(env.PIPELINE_KV, dayKey(date));
  if (!day) return json({ error: "not_found", date }, 404);
  return json({ date, race_keys: day.race_keys, ingested_at: day.ingested_at });
}

async function raceRow(env: Env, raceKey: string): Promise<Record<string, unknown> | null> {
  const parsed = parseRaceKey(raceKey);
  if (!parsed) return null;
  const table = await readJson<BashiraTable>(env.PIPELINE_KV, `races:${parsed.date}`);
  if (!table) return null;
  return (
    tableToObjects(table).find((row) => {
      const id = cellString(row, "race_id");
      if (id) return id === raceKey;
      const track = cellString(row, "race_track");
      const venue = track ? venueCodeOf(track) : null;
      const raceNo = cellNumber(row, "race_number");
      return venue === parsed.venueCode && raceNo === parsed.raceNo;
    }) ?? null
  );
}

export async function assembleRaceCard(env: Env, raceKey: string): Promise<Response> {
  const parsed = parseRaceKey(raceKey);
  if (!parsed) return json({ error: "invalid_race_key" }, 400);
  const race = await raceRow(env, raceKey);
  const entries = await readJson<BashiraTable>(env.PIPELINE_KV, entriesKey(raceKey));
  if (!race || !entries) return json({ error: "not_found", race_key: raceKey }, 404);

  const coursePrompt = await readPrompt(env.PIPELINE_KV, coursePromptName(env));
  const promptVersion = coursePrompt?.version ?? "0";
  const venue = cellString(race, "race_track") ?? "";
  const surface = cellString(race, "surface") ?? "";
  const distance = cellNumber(race, "distance") ?? 0;
  const courseSide = cellString(race, "course_side") || "なし";
  const cache = await readCourseCache(env.PIPELINE_KV, promptVersion, venue, surface, distance, courseSide);
  const dayStats = await readJson<JockeyTrainerStatsDoc>(env.PIPELINE_KV, `stats:jockey_trainer:day:${parsed.date}`);
  const migrated = dayStats ?? (await readJockeyTrainerStats(env.PIPELINE_KV));
  const baba = await loadBabaSummary(env, parsed.venueCode, parsed.date);
  const courseStats = (await readJson<ReturnType<typeof parseCourseStats>>(env.PIPELINE_KV, courseStatsKey(raceKey))) ?? [];
  const careerStats = (await readJson<ReturnType<typeof parseCareerStats>>(env.PIPELINE_KV, careerStatsKey(raceKey))) ?? [];
  const externalRuns = (await readJson<ExternalHorse[]>(env.PIPELINE_KV, externalRunsKey(raceKey))) ?? [];

  const card = buildRaceCard({
    raceKey,
    race,
    entries,
    courseStats,
    careerStats,
    externalRuns,
    jockeyTrainer: migrated,
    baba,
    courseFeature: cache
      ? { key: cache.key, text: cache.text, promptVersion: cache.prompt_version }
      : null,
  });
  const factMarkdown = buildFactMarkdown(card.markdown, courseStats, entries, race);
  await writeJson(env.PIPELINE_KV, cardKey(raceKey), { ...card, fact_markdown: factMarkdown, built_at: new Date().toISOString() });

  return json({
    race_key: raceKey,
    markdown: card.markdown,
    course_cache: {
      hit: card.course_cache_hit,
      key: courseCacheKey(promptVersion, venue, surface, distance, courseSide),
      prompt_name: coursePromptName(env),
      prompt_version: promptVersion,
      text: cache?.text ?? null,
    },
    prediction_prompt_name: predictionPromptName(env),
  });
}

export async function handleRaceCard(req: Request, env: Env): Promise<Response> {
  const raceKey = new URL(req.url).searchParams.get("race_key") ?? "";
  return assembleRaceCard(env, raceKey);
}

export async function handlePrompt(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "PUT" || req.method === "POST") {
    let parsed: unknown;
    try {
      parsed = await readBody(req);
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
    if (!parsed || typeof parsed !== "object") return json({ error: "invalid_body" }, 400);
    const body = parsed as Partial<PromptRecord>;
    if (!body.name?.trim() || !body.version?.trim() || typeof body.body !== "string") {
      return json({ error: "invalid_prompt" }, 400);
    }
    const record: PromptRecord = {
      name: body.name.trim(),
      version: body.version.trim(),
      body: body.body,
      updated_at: new Date().toISOString(),
    };
    await writeJson(env.PIPELINE_KV, `prompt:${record.name}`, record);
    return json({ ok: true, name: record.name, version: record.version });
  }
  const name = url.searchParams.get("name")?.trim() ?? "";
  if (!name) return json({ error: "missing_name" }, 400);
  const prompt = await readPrompt(env.PIPELINE_KV, name);
  if (!prompt) return json({ error: "not_found", name }, 404);
  return json(prompt);
}

export async function handleCourseFeatures(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const promptVersion = url.searchParams.get("prompt_version") ?? "";
    const venue = url.searchParams.get("venue") ?? "";
    const surface = url.searchParams.get("surface") ?? "";
    const distance = Number(url.searchParams.get("distance") ?? "");
    const courseSide = url.searchParams.get("course_side") || "なし";
    if (!promptVersion || !venue || !surface || !Number.isFinite(distance)) {
      return json({ error: "missing_query" }, 400);
    }
    const cache = await readCourseCache(env.PIPELINE_KV, promptVersion, venue, surface, distance, courseSide);
    if (!cache) {
      return json({
        hit: false,
        key: courseCacheKey(promptVersion, venue, surface, distance, courseSide),
      });
    }
    return json({ hit: true, ...cache });
  }

  let parsed: unknown;
  try {
    parsed = await readBody(req);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!parsed || typeof parsed !== "object") return json({ error: "invalid_body" }, 400);
  const body = parsed as Partial<CourseCacheRecord>;
  if (
    !body.prompt_version?.trim() ||
    !body.venue?.trim() ||
    !body.surface?.trim() ||
    typeof body.distance !== "number" ||
    !body.course_side?.trim() ||
    typeof body.text !== "string" ||
    !body.text.trim()
  ) {
    return json({ error: "invalid_course_feature" }, 400);
  }
  const key = courseCacheKey(
    body.prompt_version.trim(),
    body.venue.trim(),
    body.surface.trim(),
    body.distance,
    body.course_side.trim(),
  );
  const record: CourseCacheRecord = {
    key,
    text: body.text,
    prompt_version: body.prompt_version.trim(),
    venue: body.venue.trim(),
    surface: body.surface.trim(),
    distance: body.distance,
    course_side: body.course_side.trim(),
    saved_at: new Date().toISOString(),
  };
  await writeCourseCache(env.PIPELINE_KV, record);
  return json({ ok: true, key, ttl_seconds: 90 * 24 * 60 * 60 });
}

export async function handlePredictions(req: Request, env: Env): Promise<Response> {
  let parsed: unknown;
  try {
    parsed = await readBody(req);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!parsed || typeof parsed !== "object") return json({ error: "invalid_body" }, 400);
  const body = parsed as {
    race_key?: string;
    race_name?: string;
    markdown?: string;
    confidence?: string;
    upset?: string;
    index_distribution?: string;
    bets?: unknown;
    facts?: unknown;
    prompt_version?: string;
    model?: string;
  };
  const raceKey = body.race_key?.trim() ?? "";
  const parsedKey = parseRaceKey(raceKey);
  if (!parsedKey) return json({ error: "invalid_race_key" }, 400);
  const markdown = body.markdown;
  const bets = body.bets;
  const raceName = body.race_name?.trim() ?? "";
  const confidence = body.confidence?.trim() ?? "";
  const upset = body.upset?.trim() ?? "";
  const indexDistribution = body.index_distribution?.trim() ?? "";
  if (!raceName) return json({ error: "missing_race_name" }, 400);
  if (typeof markdown !== "string" || !markdown.trim()) return json({ error: "missing_markdown" }, 400);
  const markdownProblem = predictionMarkdownProblem(markdown);
  if (markdownProblem) return json({ error: "invalid_markdown", message: markdownProblem }, 400);
  if (confidence !== "A" && confidence !== "B" && confidence !== "C") {
    return json({ error: "invalid_confidence", message: "自信度は A、B、C のどれか。括弧は付けない" }, 400);
  }
  if (upset !== "堅実" && upset !== "中波乱" && upset !== "大波乱") {
    return json({ error: "invalid_upset", message: "波乱度は 堅実、中波乱、大波乱 のどれか。括弧は付けない" }, 400);
  }
  if (!indexDistribution) return json({ error: "missing_index_distribution" }, 400);
  if (!Array.isArray(bets) || bets.some((item) => !Number.isInteger(item) || item < 1 || item > 18)) {
    return json({ error: "invalid_bets" }, 400);
  }
  if (!body.prompt_version?.trim() || !body.model?.trim()) return json({ error: "missing_prompt_or_model" }, 400);
  if (body.facts == null) return json({ error: "missing_facts" }, 400);

  // 見出しの検査のあとで複勝率を併記する。失敗しても元の本文のまま保存する。買い目には使わない。
  const annotatedMarkdown = await annotatePredictionMarkdown(env.PIPELINE_KV, raceKey, markdown);

  const enabled = await readGrokEnabledStable(env.PIPELINE_KV);
  const record: PredictionRecord = {
    race_key: raceKey,
    markdown: annotatedMarkdown,
    bets: bets as number[],
    facts: body.facts,
    prompt_version: body.prompt_version.trim(),
    model: body.model.trim(),
    received_at: new Date().toISOString(),
    notion_written: false,
    notion_mode: null,
    race_name: raceName,
    confidence,
    upset,
    index_distribution: indexDistribution,
  };

  let skippedReason: string | null = enabled ? null : "grok_disabled";
  let notionMode: NotionWriteMode | null = null;
  if (enabled) {
    if (!notionConfigured(env)) {
      return json({ error: "notion_not_configured" }, 503);
    }
    const already = await readJson<NotionPageIds>(env.PIPELINE_KV, notionPagesKey(raceKey));
    const card = await readJson<{ markdown?: string; fact_markdown?: string }>(env.PIPELINE_KV, cardKey(raceKey));
    const day = await readJson<DayRecord>(env.PIPELINE_KV, dayKey(parsedKey.date));
    const venue = venueNameOf(parsedKey.venueCode);
    const factMarkdown = [
      card?.fact_markdown ?? card?.markdown ?? "",
      "",
      "## Grok Bot のファクト",
      "",
      typeof body.facts === "string" ? body.facts : JSON.stringify(body.facts, null, 2),
    ].join("\n");
    try {
      const writer = new NotionApiWriter(env);
      const saved = await writer.saveRacePages(
        already,
        {
          raceKey,
          date: parsedKey.date,
          venue,
          raceNo: parsedKey.raceNo,
          markdown: factMarkdown,
          source: day?.source || "bashira",
          promptVersion: record.prompt_version,
          model: record.model,
          fetchedAt: day?.ingested_at || record.received_at,
        },
        {
          raceKey,
          raceName,
          date: parsedKey.date,
          venue,
          raceNo: parsedKey.raceNo,
          markdown: annotatedMarkdown,
          confidence,
          upset,
          indexDistribution,
          pageUrl: predictionPageUrl(env, raceKey, parsedKey.date),
        },
      );
      await writeJson(env.PIPELINE_KV, notionPagesKey(raceKey), {
        prediction_page_id: saved.predictionPageId,
        fact_page_id: saved.factPageId,
      });
      record.notion_written = true;
      notionMode = saved.mode;
      record.notion_mode = saved.mode;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(JSON.stringify({ event: "notion_write_failed", race_key: raceKey }));
      return json({ error: "notion_write_failed", message }, 502);
    }
  }

  await writeJson(env.PIPELINE_KV, predictionKey(raceKey), record);
  const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
  if (job) {
    job.status = "completed";
    job.completed_at = record.received_at;
    await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
  }

  return json({
    ok: true,
    race_key: raceKey,
    stored: true,
    notion_written: record.notion_written,
    notion_mode: notionMode,
    grok_enabled: enabled,
    skipped_notion_reason: skippedReason,
  });
}

export async function handleJobs(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  if (req.method === "GET") {
    const raceKey = url.searchParams.get("race_key");
    const date = url.searchParams.get("date");
    if (raceKey) {
      const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
      if (!job) return json({ error: "not_found", race_key: raceKey }, 404);
      return json(job);
    }
    if (!date || !isYmd(date)) return json({ error: "invalid_date" }, 400);
    const day = await readJson<DayRecord>(env.PIPELINE_KV, dayKey(date));
    if (!day) return json({ date, jobs: [] });
    const jobs = [];
    for (const key of day.race_keys) {
      const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(key));
      if (job) jobs.push(job);
    }
    return json({ date, jobs });
  }

  let parsed: unknown;
  try {
    parsed = await readBody(req);
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  const raceKey = parsed && typeof parsed === "object" ? String((parsed as { race_key?: string }).race_key ?? "") : "";
  const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
  if (!job) return json({ error: "not_found", race_key: raceKey }, 404);
  return json(job);
}

async function dispatchPrediction(env: Env, job: JobRecord, fetchImpl: typeof fetch): Promise<boolean> {
  const cardResponse = await assembleRaceCard(env, job.race_key);
  if (!cardResponse.ok) {
    job.last_error = `race_card_failed:${cardResponse.status}`;
    return false;
  }
  const card = (await cardResponse.json()) as {
    course_cache: { hit: boolean; key: string; prompt_version: string };
  };
  job.attempts += 1;
  job.status = "dispatched";
  job.dispatched_at = new Date().toISOString();
  const payload = {
    type: "predict_race",
    race_key: job.race_key,
    date: job.date,
    attempt: job.attempts,
    course_cache: card.course_cache,
  };
  const result = await postGrokWebhook(
    env.GROK_PREDICT_WEBHOOK_URL,
    env.GROK_PREDICT_WEBHOOK_KEY,
    payload,
    fetchImpl,
  );
  if (!result.ok) {
    job.last_error = `predict_webhook_failed:${result.status ?? "network"}`;
    return false;
  }
  job.last_error = null;
  return true;
}

const DISABLED_RETRY_LIMIT = 5;
const DISABLED_RETRY_DELAY_SECONDS = 90;

function queueBody(job: JobRecord): { race_key: string; generation?: number } {
  return job.generation ? { race_key: job.race_key, generation: job.generation } : { race_key: job.race_key };
}

export async function processRaceMessage(
  env: Env,
  raceKey: string,
  fetchImpl: typeof fetch = fetch,
  messageGeneration?: number,
): Promise<"ack" | "retry"> {
  const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
  if (!job) return "ack";
  if (typeof messageGeneration === "number") {
    const jobGeneration = job.generation ?? 0;
    // 手動実行のリセットがまだ読めないときは、完了済みと決めつけずにやり直す。
    if (jobGeneration < messageGeneration) return "retry";
    if (jobGeneration > messageGeneration) return "ack";
  } else if (job.status === "completed" || job.status === "failed") {
    // cron と ingest の重複配信。完了済み・失敗済みは飛ばす。
    return "ack";
  }
  if (job.status === "completed" || job.status === "failed") {
    // 同じ世代の手動実行が、すでに終わったあとに重複して届いたとき。
    return "ack";
  }

  const enabled = await readGrokEnabled(env.PIPELINE_KV);
  if (!enabled) {
    // 積んだ時点では有効だった。古い false を読んだ可能性があるので、黙って捨てない。
    const retries = job.disabled_retries ?? 0;
    if (retries < DISABLED_RETRY_LIMIT) {
      job.disabled_retries = retries + 1;
      job.last_error = "grok_disabled_waiting";
      await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
      await env.RACE_QUEUE.send(queueBody(job), { delaySeconds: DISABLED_RETRY_DELAY_SECONDS });
      return "ack";
    }
    job.last_error = "grok_disabled";
    await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
    return "ack";
  }
  if (job.last_error === "grok_disabled_waiting" || job.last_error === "grok_disabled") {
    job.last_error = null;
    job.disabled_retries = 0;
  }

  if (job.status === "dispatched" && job.dispatched_at) {
    const elapsed = Date.now() - new Date(job.dispatched_at).getTime();
    if (elapsed < timeoutSeconds(env) * 1000) {
      const remain = Math.max(1, Math.ceil((timeoutSeconds(env) * 1000 - elapsed) / 1000));
      await env.RACE_QUEUE.send(queueBody(job), { delaySeconds: Math.min(remain, 86400) });
      return "ack";
    }
  }

  if (job.attempts >= maxAttempts(env) && job.status === "dispatched") {
    job.status = "failed";
    job.last_error = job.last_error ?? "prediction_timeout";
    await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
    await postNotify(env, raceFailedPayload({ raceKey, attempts: job.attempts, error: job.last_error }), fetchImpl);
    return "ack";
  }

  const ok = await dispatchPrediction(env, job, fetchImpl);
  await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
  if (!ok) {
    if (job.attempts >= maxAttempts(env)) {
      job.status = "failed";
      await writeJson(env.PIPELINE_KV, jobKey(raceKey), job);
      await postNotify(
        env,
        raceFailedPayload({ raceKey, attempts: job.attempts, error: job.last_error ?? "dispatch_failed" }),
        fetchImpl,
      );
      return "ack";
    }
    return "retry";
  }
  await env.RACE_QUEUE.send(queueBody(job), { delaySeconds: Math.min(timeoutSeconds(env), 86400) });
  return "ack";
}

export async function kickDataFetch(
  env: Env,
  date: string,
  source: "cron" | "kick" | "run",
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  const enabled = await readGrokEnabledStable(env.PIPELINE_KV);
  if (!enabled) {
    return json({ ok: false, skipped: true, reason: "grok_disabled", date }, 200);
  }
  const result = await postGrokWebhook(
    env.GROK_DATA_WEBHOOK_URL,
    env.GROK_DATA_WEBHOOK_KEY,
    { type: "fetch_race_data", date, source },
    fetchImpl,
  );
  if (!result.ok) {
    return json({ ok: false, error: "data_webhook_failed", status: result.status, date }, 502);
  }
  return json({ ok: true, date, source });
}
