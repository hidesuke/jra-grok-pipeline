import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { handleIngest, processRaceMessage } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv, type MemoryQueue } from "./helpers.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/arima-2026-12-27.json", import.meta.url).pathname, "utf8"),
) as Record<string, unknown>;

const RACE_KEY = "20261227-06-11";

async function primedEnv() {
  const env = memoryEnv();
  await writeGrokEnabled(env.PIPELINE_KV, true);
  return env;
}

async function ingest(env: ReturnType<typeof memoryEnv>, body: Record<string, unknown> = fixture) {
  return handleIngest(
    new Request("https://example.test/ingest", { method: "POST", body: JSON.stringify(body) }),
    env,
  );
}

async function markJob(env: ReturnType<typeof memoryEnv>, patch: Record<string, unknown>) {
  const current = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as Record<string, unknown>;
  await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, { ...current, ...patch });
}

describe("同じ日付の ingest の重複", () => {
  it("完了済みジョブは上書きせず、キューにも積まない", async () => {
    const env = await primedEnv();
    expect((await ingest(env)).status).toBe(200);
    await markJob(env, {
      status: "completed",
      attempts: 1,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: "2026-12-26T08:10:00Z",
    });
    await env.PIPELINE_KV.put(`entries:${RACE_KEY}`, JSON.stringify({ stale: true }));

    const second = await ingest(env);
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({
      ok: true,
      race_keys: [RACE_KEY],
      enqueued: 0,
      skipped_existing: [RACE_KEY],
      grok_enabled: true,
    });

    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      completed_at: string | null;
    };
    expect(job.status).toBe("completed");
    expect(job.attempts).toBe(1);
    expect(job.completed_at).toBe("2026-12-26T08:10:00Z");

    const entries = JSON.parse((await env.PIPELINE_KV.get(`entries:${RACE_KEY}`)) ?? "{}") as { stale?: boolean };
    expect(entries.stale).toBeUndefined();

    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([{ race_key: RACE_KEY }]);
  });

  it("予想中と失敗済みも積まない", async () => {
    for (const status of ["dispatched", "failed"] as const) {
      const env = await primedEnv();
      await ingest(env);
      await markJob(env, {
        status,
        attempts: 2,
        dispatched_at: "2026-12-26T08:00:00Z",
        last_error: status === "failed" ? "prediction_timeout" : null,
      });

      const second = await ingest(env);
      expect(await second.json()).toMatchObject({
        enqueued: 0,
        skipped_existing: [RACE_KEY],
      });
      const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
        status: string;
        attempts: number;
      };
      expect(job.status).toBe(status);
      expect(job.attempts).toBe(2);
      const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
      expect(queue.messages).toHaveLength(1);
    }
  });

  it("queued のジョブは中身を維持して積み直す", async () => {
    const env = await primedEnv();
    await ingest(env);
    await markJob(env, {
      status: "queued",
      attempts: 0,
      last_error: "grok_disabled",
      disabled_retries: 2,
    });

    const second = await ingest(env);
    expect(await second.json()).toMatchObject({
      enqueued: 1,
      skipped_existing: [],
    });
    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      last_error: string | null;
      disabled_retries: number;
    };
    expect(job).toMatchObject({
      status: "queued",
      attempts: 0,
      last_error: null,
      disabled_retries: 2,
    });
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([{ race_key: RACE_KEY }, { race_key: RACE_KEY }]);
  });

  it("force なら完了済みでも queued に戻して積み直す", async () => {
    const env = await primedEnv();
    await ingest(env);
    await markJob(env, {
      status: "completed",
      attempts: 3,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: "2026-12-26T08:10:00Z",
      last_error: "prediction_timeout",
    });

    const forced = await ingest(env, { ...fixture, force: true });
    expect(await forced.json()).toMatchObject({
      enqueued: 1,
      skipped_existing: [],
    });
    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      completed_at: string | null;
      last_error: string | null;
    };
    expect(job).toMatchObject({
      status: "queued",
      attempts: 0,
      completed_at: null,
      last_error: null,
    });
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([{ race_key: RACE_KEY }, { race_key: RACE_KEY }]);
  });

  it("重複メッセージは完了済みなら予想を飛ばす", async () => {
    const env = memoryEnv({
      GROK_PREDICT_WEBHOOK_URL: "https://example.test/predict",
      GROK_PREDICT_WEBHOOK_KEY: "predict-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    await ingest(env);
    await markJob(env, {
      status: "completed",
      attempts: 1,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: "2026-12-26T08:10:00Z",
    });
    const settled = await processRaceMessage(env, RACE_KEY);
    expect(settled).toBe("ack");
    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as { status: string; attempts: number };
    expect(job.status).toBe("completed");
    expect(job.attempts).toBe(1);
  });
});
