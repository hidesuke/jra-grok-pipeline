import { authorizeAccess } from "./access.ts";
import { babaDebug, babaLatest, corsPreflight } from "./babaRoute.ts";
import type { Env, RaceQueueMessage } from "./env.ts";
import {
  handleCourseFeatures,
  handleIngest,
  handleJobs,
  handlePredictions,
  handlePrompt,
  handleRaceCard,
  handleRaces,
  kickDataFetch,
  processRaceMessage,
} from "./pipeline.ts";
import { dataMissingPayload, postNotify } from "./notify.ts";
import { isMeetingDate } from "./schedules/index.ts";
import { readGrokEnabled, readGrokEnabledStable, readJson, writeGrokEnabled, type DayRecord, type JobRecord } from "./store.ts";
import { dayKey, ingestKey, jobKey } from "./kvKeys.ts";
import { isYmd, jstDateKey, jstHourMinute } from "./time.ts";

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
}

function isBabaPath(path: string): boolean {
  return path === "/baba" || path === "/baba/latest";
}

async function handleKick(req: Request, env: Env): Promise<Response> {
  let date = jstDateKey(new Date(), 1);
  if (req.method === "POST") {
    try {
      const body = (await req.json()) as { date?: string };
      if (body?.date) date = body.date;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
  } else {
    date = new URL(req.url).searchParams.get("date") || date;
  }
  if (!isYmd(date)) return json({ error: "invalid_date" }, 400);
  return kickDataFetch(env, date, "kick");
}

async function handleRun(req: Request, env: Env): Promise<Response> {
  let date = jstDateKey(new Date(), 1);
  let raceKey: string | undefined;
  if (req.method === "POST") {
    try {
      const body = (await req.json()) as { date?: string; race_key?: string };
      if (body?.date) date = body.date;
      raceKey = body?.race_key;
    } catch {
      return json({ error: "invalid_json" }, 400);
    }
  } else {
    const url = new URL(req.url);
    date = url.searchParams.get("date") || date;
    raceKey = url.searchParams.get("race_key") || undefined;
  }
  if (!isYmd(date)) return json({ error: "invalid_date" }, 400);

  const day = await readJson<DayRecord>(env.PIPELINE_KV, dayKey(date));
  if (raceKey) {
    if (!(await readGrokEnabledStable(env.PIPELINE_KV))) {
      return json({ ok: false, skipped: true, reason: "grok_disabled" });
    }
    await resetDisabledJob(env, raceKey);
    await env.RACE_QUEUE.send({ race_key: raceKey });
    return json({ ok: true, date, race_keys: [raceKey], enqueued: 1 });
  }
  if (day) {
    if (!(await readGrokEnabledStable(env.PIPELINE_KV))) {
      return json({ ok: false, skipped: true, reason: "grok_disabled", date });
    }
    for (const key of day.race_keys) await resetDisabledJob(env, key);
    await env.RACE_QUEUE.sendBatch(day.race_keys.map((race_key) => ({ body: { race_key } })));
    return json({ ok: true, date, race_keys: day.race_keys, enqueued: day.race_keys.length, mode: "requeue" });
  }
  return kickDataFetch(env, date, "run");
}

async function handleGrokEnabled(req: Request, env: Env): Promise<Response> {
  if (req.method === "GET") {
    return json({ grok_enabled: await readGrokEnabled(env.PIPELINE_KV) });
  }
  let parsed: { grok_enabled?: unknown };
  try {
    parsed = (await req.json()) as { grok_enabled?: unknown };
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (typeof parsed.grok_enabled !== "boolean") return json({ error: "invalid_grok_enabled" }, 400);
  await writeGrokEnabled(env.PIPELINE_KV, parsed.grok_enabled);
  return json({ grok_enabled: parsed.grok_enabled });
}

async function handleFetch(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";

  if (path === "/baba/latest") {
    if (req.method === "OPTIONS") return corsPreflight();
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD, OPTIONS" } });
    }
    return babaLatest(req, env);
  }
  if (path === "/baba") {
    if (req.method !== "GET" && req.method !== "HEAD") {
      return new Response("Method not allowed\n", { status: 405, headers: { Allow: "GET, HEAD" } });
    }
    return babaDebug(req, env);
  }

  if (!isBabaPath(path)) {
    const denied = await authorizeAccess(req, env);
    if (denied) return denied;
  }

  if (path === "/ingest" && req.method === "POST") return handleIngest(req, env);
  if (path === "/races" && req.method === "GET") return handleRaces(req, env);
  if (path === "/race-card" && req.method === "GET") return handleRaceCard(req, env);
  if (path === "/prompt" && (req.method === "GET" || req.method === "PUT" || req.method === "POST")) {
    return handlePrompt(req, env);
  }
  if (path === "/predictions" && req.method === "POST") return handlePredictions(req, env);
  if (path === "/jobs" && (req.method === "GET" || req.method === "POST")) return handleJobs(req, env);
  if (path === "/course-features" && (req.method === "GET" || req.method === "PUT" || req.method === "POST")) {
    return handleCourseFeatures(req, env);
  }
  if (path === "/kick" && (req.method === "POST" || req.method === "GET")) return handleKick(req, env);
  if (path === "/run" && (req.method === "POST" || req.method === "GET")) return handleRun(req, env);
  if (path === "/grok-enabled" && (req.method === "GET" || req.method === "PUT" || req.method === "POST")) {
    return handleGrokEnabled(req, env);
  }
  if (path === "/meetings" && req.method === "GET") {
    const date = url.searchParams.get("date") || jstDateKey(new Date(), 1);
    if (!isYmd(date)) return json({ error: "invalid_date" }, 400);
    return json({ date, meeting: isMeetingDate(date) });
  }

  return new Response("Not found\n", { status: 404 });
}

async function resetDisabledJob(env: Env, raceKey: string): Promise<void> {
  const job = await readJson<JobRecord>(env.PIPELINE_KV, jobKey(raceKey));
  if (!job) return;
  if (job.last_error !== "grok_disabled" && job.last_error !== "grok_disabled_waiting") return;
  job.last_error = null;
  job.disabled_retries = 0;
  await env.PIPELINE_KV.put(jobKey(raceKey), JSON.stringify(job));
}

async function watchMissingData(env: Env, now: Date): Promise<void> {
  const enabled = await readGrokEnabledStable(env.PIPELINE_KV);
  if (!enabled) return;
  const raceDate = jstDateKey(now, 1);
  if (!isMeetingDate(raceDate)) return;
  const ingested = await env.PIPELINE_KV.get(ingestKey(raceDate));
  if (ingested) return;
  await postNotify(env, dataMissingPayload(raceDate, now));
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const response = await handleFetch(req, env);
    const headers = new Headers(response.headers);
    if (!headers.has("X-Robots-Tag")) headers.set("X-Robots-Tag", "noindex, nofollow, noarchive");
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
  },

  async scheduled(controller: ScheduledController, env: Env): Promise<void> {
    const now = new Date(controller.scheduledTime);
    const { hour, minute } = jstHourMinute(now);
    console.log(JSON.stringify({ event: "cron", cron: controller.cron, hour, minute }));
    if (hour === 16 && minute === 45) {
      const raceDate = jstDateKey(now, 1);
      if (!isMeetingDate(raceDate)) {
        console.log(JSON.stringify({ event: "cron_skip_no_meeting", date: raceDate }));
        return;
      }
      await kickDataFetch(env, raceDate, "cron");
      return;
    }
    if (hour === 17 && minute === 30) {
      await watchMissingData(env, now);
    }
  },

  async queue(batch: MessageBatch<RaceQueueMessage>, env: Env): Promise<void> {
    for (const message of batch.messages) {
      const raceKey = message.body?.race_key;
      if (!raceKey) {
        message.ack();
        continue;
      }
      try {
        const result = await processRaceMessage(env, raceKey);
        if (result === "retry") message.retry();
        else message.ack();
      } catch (error) {
        console.error(JSON.stringify({ event: "queue_error", race_key: raceKey, error: String(error) }));
        message.retry();
      }
    }
  },
};
