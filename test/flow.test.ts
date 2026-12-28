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
    expect(cardBody.markdown).toContain("当該コース");
    expect(cardBody.markdown).toContain("父");
    expect(cardBody.markdown).toContain("斤量種別");
    expect(cardBody.course_cache.hit).toBe(false);

    const notionCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      notionCalls.push({ url, body });
      if (url.includes("/query")) return Response.json({ results: [] });
      if (url.endsWith("/pages") && init?.method === "POST") {
        const id = notionCalls.filter((call) => call.url.endsWith("/pages")).length === 1 ? "fact-page" : "prediction-page";
        return Response.json({ id });
      }
      return Response.json({ ok: true });
    }) as typeof fetch;
    env.NOTION_TOKEN = "test-token";
    env.NOTION_PREDICTION_DB_ID = "prediction-db";
    env.NOTION_FACT_DB_ID = "fact-db";

    const markdown = [
      "## レース情報",
      "有馬記念",
      "## レース総合判定",
      "本線",
      "## 競馬新聞風印予想",
      "◎1",
      "## 買い目推奨・馬券戦術",
      "1-2-3",
      "## 予想の観点・注目ポイント",
      "先行",
      "## 関連コース",
      "東京芝",
      "## 展開予想",
      "平均",
      "## 指数ランキングと短評",
      "1位",
      "---",
      "## 版のフッター",
      "プロンプト 1.0",
    ].join("\n");

    let prediction: Response;
    try {
      prediction = await handlePredictions(
        new Request("https://example.test/predictions", {
          method: "POST",
          body: JSON.stringify({
            race_key: "20261227-06-11",
            race_name: "有馬記念",
            markdown,
            confidence: "B",
            upset: "中波乱",
            index_distribution: "標準",
            bets: [1, 2, 3],
            facts: { note: "fixture" },
            prompt_version: "1.0",
            model: "grok-fixture",
          }),
        }),
        env,
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
    expect(prediction.status).toBe(200);
    const saved = (await prediction.json()) as { ok: boolean; notion_written: boolean; notion_mode: string };
    expect(saved.ok).toBe(true);
    expect(saved.notion_written).toBe(true);
    expect(saved.notion_mode).toBe("created");
    const factCreate = notionCalls.find((call) => call.url.endsWith("/pages") && (call.body.parent as { database_id?: string })?.database_id === "fact-db");
    const predictionCreate = notionCalls.find(
      (call) => call.url.endsWith("/pages") && (call.body.parent as { database_id?: string })?.database_id === "prediction-db",
    );
    expect(factCreate?.body.properties).toMatchObject({
      race_key: { rich_text: [{ text: { content: "20261227-06-11" } }] },
      競馬場: { select: { name: "中山" } },
      レース番号: { select: { name: "11" } },
    });
    expect(predictionCreate?.body.properties).toMatchObject({
      名前: { title: [{ text: { content: "有馬記念" } }] },
      自信度: { rich_text: [{ text: { content: "B" } }] },
      波乱度: { rich_text: [{ text: { content: "中波乱" } }] },
      レース: { select: { name: "11" } },
    });
    expect(JSON.stringify(predictionCreate?.body.properties)).not.toContain("予想結果");
    const children = predictionCreate?.body.children as Array<{ type: string }>;
    expect(children.some((block) => block.type === "heading_2")).toBe(true);
    expect(children.some((block) => block.type === "divider")).toBe(true);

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
