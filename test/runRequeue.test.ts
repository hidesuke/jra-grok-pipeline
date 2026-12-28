import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { handleRun } from "../src/index.ts";
import { handleIngest, processRaceMessage } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv, type MemoryQueue } from "./helpers.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/arima-2026-12-27.json", import.meta.url).pathname, "utf8"),
) as unknown;

const RACE_KEY = "20261227-06-11";

async function ingestOne(env: ReturnType<typeof memoryEnv>) {
  await writeGrokEnabled(env.PIPELINE_KV, true);
  await writeJson(env.PIPELINE_KV, "prompt:course_system", {
    name: "course_system",
    version: "1.0",
    body: "コースを説明する",
    updated_at: "2026-12-26T00:00:00Z",
  });
  const ingest = await handleIngest(
    new Request("https://example.test/ingest", { method: "POST", body: JSON.stringify(fixture) }),
    env,
  );
  expect(ingest.status).toBe(200);
}

async function markJob(
  env: ReturnType<typeof memoryEnv>,
  patch: Record<string, unknown>,
) {
  const current = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as Record<string, unknown>;
  await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, { ...current, ...patch });
}

describe("手動実行の積み直し", () => {
  it("完了済みジョブを初期化して予想 Webhook を飛ばす", async () => {
    const env = memoryEnv({
      GROK_PREDICT_WEBHOOK_URL: "https://example.test/predict",
      GROK_PREDICT_WEBHOOK_KEY: "predict-key",
    });
    await ingestOne(env);
    await markJob(env, {
      status: "completed",
      attempts: 2,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: "2026-12-26T08:10:00Z",
      last_error: null,
      disabled_retries: 0,
    });

    const run = await handleRun(
      new Request("https://example.test/run", {
        method: "POST",
        body: JSON.stringify({ date: "2026-12-27", race_key: RACE_KEY }),
      }),
      env,
    );
    expect(run.status).toBe(200);
    expect(await run.json()).toMatchObject({ ok: true, race_keys: [RACE_KEY], enqueued: 1 });

    const reset = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      dispatched_at: string | null;
      completed_at: string | null;
      last_error: string | null;
      disabled_retries: number;
      generation: number;
    };
    expect(reset).toMatchObject({
      status: "queued",
      attempts: 0,
      dispatched_at: null,
      completed_at: null,
      last_error: null,
      disabled_retries: 0,
      generation: 1,
    });

    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages.at(-1)).toEqual({ race_key: RACE_KEY, generation: 1 });

    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const settled = await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch, 1);
    expect(settled).toBe("ack");
    expect(fetchMock).toHaveBeenCalled();
    const webhookBody = JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1]?.body));
    expect(webhookBody).toMatchObject({ type: "predict_race", race_key: RACE_KEY, attempt: 1 });

    const dispatched = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      dispatched_at: string | null;
    };
    expect(dispatched.status).toBe("dispatched");
    expect(dispatched.attempts).toBe(1);
    expect(dispatched.dispatched_at).toBeTruthy();
  });

  it("通常経路のメッセージは完了済みジョブを飛ばす", async () => {
    const env = memoryEnv({
      GROK_PREDICT_WEBHOOK_URL: "https://example.test/predict",
      GROK_PREDICT_WEBHOOK_KEY: "predict-key",
    });
    await ingestOne(env);
    await markJob(env, {
      status: "completed",
      attempts: 1,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: "2026-12-26T08:10:00Z",
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const settled = await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch);
    expect(settled).toBe("ack");
    expect(fetchMock).not.toHaveBeenCalled();
    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
    };
    expect(job.status).toBe("completed");
    expect(job.attempts).toBe(1);
  });

  it("日付だけの手動実行はその日の全レースを初期化する", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, true);
    await writeJson(env.PIPELINE_KV, "day:2026-12-27", {
      date: "2026-12-27",
      race_keys: [RACE_KEY, "20261227-06-10"],
      ingested_at: "2026-12-26T07:00:00Z",
      source: "bashira",
    });
    for (const raceKey of [RACE_KEY, "20261227-06-10"]) {
      await writeJson(env.PIPELINE_KV, `job:${raceKey}`, {
        race_key: raceKey,
        date: "2026-12-27",
        status: raceKey === RACE_KEY ? "failed" : "completed",
        attempts: 3,
        dispatched_at: "2026-12-26T08:00:00Z",
        completed_at: "2026-12-26T08:10:00Z",
        last_error: "grok_disabled",
        disabled_retries: 5,
      });
    }

    const run = await handleRun(
      new Request("https://example.test/run", {
        method: "POST",
        body: JSON.stringify({ date: "2026-12-27" }),
      }),
      env,
    );
    expect(await run.json()).toMatchObject({ ok: true, enqueued: 2, mode: "requeue" });

    for (const raceKey of [RACE_KEY, "20261227-06-10"]) {
      const job = JSON.parse((await env.PIPELINE_KV.get(`job:${raceKey}`)) ?? "{}") as {
        status: string;
        attempts: number;
        last_error: string | null;
        completed_at: string | null;
        disabled_retries: number;
        generation: number;
      };
      expect(job).toMatchObject({
        status: "queued",
        attempts: 0,
        last_error: null,
        completed_at: null,
        disabled_retries: 0,
        generation: 1,
      });
    }
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([
      { race_key: RACE_KEY, generation: 1 },
      { race_key: "20261227-06-10", generation: 1 },
    ]);
  });
});
