import { describe, expect, it } from "vitest";
import { handlePredictions } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";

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

const body = {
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
};

describe("predictions の Notion 書き込み条件", () => {
  it("grok_enabled が false なら KV に保存し、Notion には書かない", async () => {
    const env = memoryEnv({
      NOTION_TOKEN: "test-token",
      NOTION_PREDICTION_DB_ID: "prediction-db",
      NOTION_FACT_DB_ID: "fact-db",
    });
    await writeGrokEnabled(env.PIPELINE_KV, false);
    await writeJson(env.PIPELINE_KV, "job:20261227-06-11", {
      race_key: "20261227-06-11",
      date: "2026-12-27",
      status: "dispatched",
      attempts: 1,
      dispatched_at: "2026-12-26T08:00:00Z",
      completed_at: null,
      last_error: null,
    });
    const original = globalThis.fetch;
    let notionCalled = false;
    globalThis.fetch = (async () => {
      notionCalled = true;
      return Response.json({ id: "should-not-create" });
    }) as typeof fetch;
    try {
      const response = await handlePredictions(
        new Request("https://example.test/predictions", { method: "POST", body: JSON.stringify(body) }),
        env,
      );
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({
        ok: true,
        stored: true,
        notion_written: false,
        notion_mode: null,
        grok_enabled: false,
        skipped_notion_reason: "grok_disabled",
      });
    } finally {
      globalThis.fetch = original;
    }
    expect(notionCalled).toBe(false);
    const saved = JSON.parse((await env.PIPELINE_KV.get("prediction:20261227-06-11")) ?? "{}") as {
      notion_written: boolean;
    };
    expect(saved.notion_written).toBe(false);
    const job = JSON.parse((await env.PIPELINE_KV.get("job:20261227-06-11")) ?? "{}") as { status: string };
    expect(job.status).toBe("completed");
  });

  it("有効でも Notion の secret が無ければ 503", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, true);
    const response = await handlePredictions(
      new Request("https://example.test/predictions", { method: "POST", body: JSON.stringify(body) }),
      env,
    );
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "notion_not_configured" });
  });
});
