import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { handleIngest, handlePredictions, handleRaceCard, processRaceMessage } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv, type MemoryQueue } from "./helpers.ts";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/arima-2026-12-27.json", import.meta.url).pathname, "utf8"),
) as unknown;

describe("有馬記念の通し", () => {
  it("ingest から predictions まで進む", async () => {
    const env = memoryEnv({
      GROK_PREDICT_WEBHOOK_URL: "https://example.test/predict",
      GROK_PREDICT_WEBHOOK_KEY: "predict-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    await writeJson(env.PIPELINE_KV, "prompt:course_system", {
      name: "course_system",
      version: "1.0",
      body: "コースを説明する",
      updated_at: "2026-12-26T00:00:00Z",
    });

    const ingest = await handleIngest(
      new Request("https://example.test/ingest", {
        method: "POST",
        body: JSON.stringify(fixture),
      }),
      env,
    );
    expect(ingest.status).toBe(200);
    const ingested = (await ingest.json()) as { race_keys: string[]; enqueued: number };
    expect(ingested.race_keys).toEqual(["20261227-06-11"]);
    expect(ingested.enqueued).toBe(1);

    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([{ race_key: "20261227-06-11" }]);

    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const settled = await processRaceMessage(env, "20261227-06-11", fetchMock as unknown as typeof fetch);
    expect(settled).toBe("ack");
    expect(fetchMock).toHaveBeenCalled();
    const webhookInit = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
    const webhookBody = JSON.parse(String(webhookInit?.body));
    expect(webhookBody).toMatchObject({
      type: "predict_race",
      race_key: "20261227-06-11",
      attempt: 1,
    });
    expect(webhookBody.course_cache.hit).toBe(false);
    expect(webhookBody.course_cache.key).toBe("course:1.0:中山:芝:2500:内");

    const card = await handleRaceCard(
      new Request("https://example.test/race-card?race_key=20261227-06-11"),
      env,
    );
    expect(card.status).toBe(200);
    const cardBody = (await card.json()) as { markdown: string; course_cache: { hit: boolean } };
    expect(cardBody.markdown).toContain("有馬記念");
    expect(cardBody.markdown).toContain("テストホースA");
    expect(cardBody.markdown).toContain("| - | - |");
    expect(cardBody.markdown).toContain("過去走");
    expect(cardBody.markdown).not.toContain("当該コース");
    expect(cardBody.course_cache.hit).toBe(false);

    const prediction = await handlePredictions(
      new Request("https://example.test/predictions", {
        method: "POST",
        body: JSON.stringify({
          race_key: "20261227-06-11",
          prediction: { markdown: "## 予想\n本命は1", bets: [1, 2, 3] },
          facts: { note: "fixture" },
          prompt_version: "1.0",
          model: "grok-fixture",
        }),
      }),
      env,
    );
    expect(prediction.status).toBe(200);
    const saved = (await prediction.json()) as { ok: boolean; notion_written: boolean };
    expect(saved.ok).toBe(true);
    expect(saved.notion_written).toBe(false);

    const job = await env.PIPELINE_KV.get("job:20261227-06-11");
    expect(JSON.parse(job ?? "{}").status).toBe("completed");
  });
});

describe("認証", () => {
  it("/baba/latest は Access なしでも入口を通す", async () => {
    const env = memoryEnv();
    const original = globalThis.fetch;
    globalThis.fetch = (async () => new Response("denied", { status: 403 })) as typeof fetch;
    try {
      const response = await worker.fetch(new Request("https://example.test/baba/latest"), env);
      expect(response.status).not.toBe(401);
      expect(response.status).not.toBe(503);
    } finally {
      globalThis.fetch = original;
    }
  });

  it("/ingest は JWT が無いと 401", async () => {
    const env = memoryEnv();
    const response = await worker.fetch(
      new Request("https://example.test/ingest", { method: "POST", body: "{}" }),
      env,
    );
    expect(response.status).toBe(401);
  });
});
