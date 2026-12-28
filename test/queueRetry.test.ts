import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { handleIngest, processRaceMessage } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv, type MemoryQueue } from "./helpers.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/arima-2026-12-27.json", import.meta.url).pathname, "utf8"),
) as unknown;

const RACE_KEY = "20261227-06-11";

async function primedEnv() {
  const env = memoryEnv({
    GROK_PREDICT_WEBHOOK_URL: "https://example.test/predict",
    GROK_PREDICT_WEBHOOK_KEY: "predict-key",
    NOTIFY_WEBHOOK_URL: "https://example.test/notify",
    NOTIFY_WEBHOOK_KEY: "notify-key",
  });
  await writeGrokEnabled(env.PIPELINE_KV, true);
  await writeJson(env.PIPELINE_KV, "prompt:course_system", {
    name: "course_system",
    version: "1.0",
    body: "dummy",
    updated_at: "2026-12-26T00:00:00Z",
  });
  const ingest = await handleIngest(
    new Request("https://example.test/ingest", { method: "POST", body: JSON.stringify(fixture) }),
    env,
  );
  expect(ingest.status).toBe(200);
  return env;
}

async function ageDispatch(env: ReturnType<typeof memoryEnv>) {
  const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as Record<string, unknown>;
  job.dispatched_at = "2026-12-26T00:00:00.000Z";
  await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, job);
}

describe("キュー処理の再試行と最終失敗", () => {
  it("予想 Webhook が失敗したら retry し、上限で race_failed を送る", async () => {
    const env = await primedEnv();
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      calls.push({ url, body });
      if (url.includes("/notify")) return new Response(null, { status: 204 });
      return new Response(null, { status: 500 });
    });

    expect(await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch)).toBe("retry");
    await ageDispatch(env);
    expect(await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch)).toBe("retry");
    await ageDispatch(env);
    expect(await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch)).toBe("ack");

    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      attempts: number;
      last_error: string | null;
    };
    expect(job.status).toBe("failed");
    expect(job.attempts).toBe(3);
    expect(job.last_error).toContain("predict_webhook_failed");
    const notify = calls.find((call) => call.url.includes("/notify"));
    expect(notify?.body).toMatchObject({
      type: "race_failed",
      pipeline: "jra-grok-pipeline",
      race_key: RACE_KEY,
      attempts: 3,
    });
  });

  it("予想待ちのタイムアウト前は積み直して ack する", async () => {
    const env = await primedEnv();
    await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, {
      race_key: RACE_KEY,
      date: "2026-12-27",
      status: "dispatched",
      attempts: 1,
      dispatched_at: new Date().toISOString(),
      completed_at: null,
      last_error: null,
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch)).toBe("ack");
    expect(fetchMock).not.toHaveBeenCalled();
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages.at(-1)).toEqual({ race_key: RACE_KEY });
    expect(queue.delays.at(-1)).toBeGreaterThan(0);
  });

  it("上限到達後のタイムアウトは failed にして通知する", async () => {
    const env = await primedEnv();
    await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, {
      race_key: RACE_KEY,
      date: "2026-12-27",
      status: "dispatched",
      attempts: 3,
      dispatched_at: "2026-12-26T00:00:00.000Z",
      completed_at: null,
      last_error: null,
    });
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    expect(await processRaceMessage(env, RACE_KEY, fetchMock as unknown as typeof fetch)).toBe("ack");
    const job = JSON.parse((await env.PIPELINE_KV.get(`job:${RACE_KEY}`)) ?? "{}") as {
      status: string;
      last_error: string | null;
    };
    expect(job.status).toBe("failed");
    expect(job.last_error).toBe("prediction_timeout");
    const notifyInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>).find((call) =>
      String(call[0]).includes("/notify"),
    )?.[1];
    expect(JSON.parse(String(notifyInit?.body))).toMatchObject({
      type: "race_failed",
      race_key: RACE_KEY,
      error: "prediction_timeout",
    });
  });

  it("queue ハンドラは race_key が無いメッセージを ack し、retry 結果なら retry する", async () => {
    const env = await primedEnv();
    const acked: string[] = [];
    const retried: string[] = [];
    await writeJson(env.PIPELINE_KV, `job:${RACE_KEY}`, {
      race_key: RACE_KEY,
      date: "2026-12-27",
      status: "queued",
      attempts: 0,
      dispatched_at: null,
      completed_at: null,
      last_error: null,
    });
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response(null, { status: 500 })) as typeof fetch;
    try {
      await worker.queue(
        {
          messages: [
            {
              body: {},
              ack() {
                acked.push("missing");
              },
              retry() {
                retried.push("missing");
              },
            },
            {
              body: { race_key: RACE_KEY },
              ack() {
                acked.push(RACE_KEY);
              },
              retry() {
                retried.push(RACE_KEY);
              },
            },
          ],
        } as unknown as MessageBatch<{ race_key: string }>,
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(acked).toEqual(["missing"]);
    expect(retried).toEqual([RACE_KEY]);
  });
});
