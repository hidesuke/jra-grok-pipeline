import { describe, expect, it } from "vitest";
import { handlePredictions } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";

const RACE_KEY = "20261227-06-11";

const markdown = [
  "## レース情報",
  "有馬記念",
  "## レース総合判定",
  "本線を更新",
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
  "プロンプト 1.1",
].join("\n");

interface NotionCall {
  method: string;
  url: string;
  body: Record<string, unknown>;
}

interface PageState {
  id: string;
  archived: boolean;
  children: string[];
}

function predictionBody(overrides: Record<string, unknown> = {}) {
  return {
    race_key: RACE_KEY,
    race_name: "有馬記念",
    markdown,
    confidence: "A",
    upset: "堅実",
    index_distribution: "標準",
    bets: [1, 2, 3],
    facts: { note: "retry" },
    prompt_version: "1.1",
    model: "grok-fixture",
    ...overrides,
  };
}

async function primedEnv() {
  const env = memoryEnv();
  await writeGrokEnabled(env.PIPELINE_KV, true);
  env.NOTION_TOKEN = "test-token";
  env.NOTION_PREDICTION_DB_ID = "prediction-db";
  env.NOTION_FACT_DB_ID = "fact-db";
  await writeJson(env.PIPELINE_KV, `card:${RACE_KEY}`, {
    markdown: "馬柱",
    fact_markdown: "馬柱と過去走",
  });
  await writeJson(env.PIPELINE_KV, "day:2026-12-27", {
    date: "2026-12-27",
    race_keys: [RACE_KEY],
    ingested_at: "2026-12-26T07:00:00Z",
    source: "bashira",
  });
  return env;
}

function installNotionMock(pages: Record<string, PageState>, options?: { rateLimitOnce?: boolean }) {
  const calls: NotionCall[] = [];
  let created = 0;
  let rateLimited = false;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, url, body });

    if (options?.rateLimitOnce && !rateLimited && url.includes("/children") && method === "GET") {
      rateLimited = true;
      return new Response(JSON.stringify({ message: "rate_limited" }), {
        status: 429,
        headers: { "Retry-After": "0" },
      });
    }

    const pageMatch = url.match(/\/pages\/([^/?]+)$/);
    if (pageMatch && method === "GET") {
      const page = pages[pageMatch[1]];
      if (!page) return Response.json({ message: "not_found" }, { status: 404 });
      return Response.json({ id: page.id, archived: page.archived });
    }
    if (pageMatch && method === "PATCH") {
      const page = pages[pageMatch[1]];
      if (!page || page.archived) return Response.json({ message: "not_found" }, { status: 404 });
      return Response.json({ id: page.id, archived: false });
    }

    const childrenMatch = url.match(/\/blocks\/([^/?]+)\/children/);
    if (childrenMatch && method === "GET") {
      const page = pages[childrenMatch[1]];
      const ids = page?.children ?? [];
      const cursor = new URL(url).searchParams.get("start_cursor");
      if (!cursor && ids.length > 1) {
        return Response.json({
          results: [{ id: ids[0] }],
          has_more: true,
          next_cursor: "cursor-2",
        });
      }
      const rest = cursor ? ids.slice(1) : ids;
      return Response.json({ results: rest.map((id) => ({ id })), has_more: false, next_cursor: null });
    }
    if (childrenMatch && method === "PATCH") {
      return Response.json({ ok: true });
    }

    const deleteMatch = url.match(/\/blocks\/([^/?]+)$/);
    if (deleteMatch && method === "DELETE") {
      for (const page of Object.values(pages)) {
        page.children = page.children.filter((id) => id !== deleteMatch[1]);
      }
      return Response.json({ id: deleteMatch[1], archived: true });
    }

    if (url.includes("/query")) return Response.json({ results: [] });
    if (url.endsWith("/pages") && method === "POST") {
      created += 1;
      const id = created === 1 ? "fact-page-new" : "prediction-page-new";
      pages[id] = { id, archived: false, children: [] };
      return Response.json({ id });
    }
    return Response.json({ ok: true });
  }) as typeof fetch;

  return {
    calls,
    restore() {
      globalThis.fetch = original;
    },
  };
}

describe("Notion の再書き込み", () => {
  it("KV にページ ID があれば既存ページを更新する", async () => {
    const env = await primedEnv();
    await writeJson(env.PIPELINE_KV, `notion:${RACE_KEY}`, {
      prediction_page_id: "prediction-page-old",
      fact_page_id: "fact-page-old",
    });
    const pages: Record<string, PageState> = {
      "prediction-page-old": {
        id: "prediction-page-old",
        archived: false,
        children: ["pred-block-1", "pred-block-2"],
      },
      "fact-page-old": {
        id: "fact-page-old",
        archived: false,
        children: ["fact-block-1", "fact-block-2"],
      },
    };
    const mock = installNotionMock(pages, { rateLimitOnce: true });
    let response: Response;
    try {
      response = await handlePredictions(
        new Request("https://example.test/predictions", {
          method: "POST",
          body: JSON.stringify(predictionBody()),
        }),
        env,
      );
    } finally {
      mock.restore();
    }

    expect(response.status).toBe(200);
    const saved = (await response.json()) as { notion_written: boolean; notion_mode: string };
    expect(saved.notion_written).toBe(true);
    expect(saved.notion_mode).toBe("updated");

    const createdPages = mock.calls.filter((call) => call.method === "POST" && call.url.endsWith("/pages"));
    expect(createdPages).toHaveLength(0);

    const predictionPatch = mock.calls.find(
      (call) => call.method === "PATCH" && call.url.endsWith("/pages/prediction-page-old"),
    );
    const factPatch = mock.calls.find((call) => call.method === "PATCH" && call.url.endsWith("/pages/fact-page-old"));
    expect(predictionPatch?.body.properties).toMatchObject({
      名前: { title: [{ text: { content: "有馬記念" } }] },
      自信度: { rich_text: [{ text: { content: "A" } }] },
      ファクト: { relation: [{ id: "fact-page-old" }] },
    });
    expect(factPatch?.body.properties).toMatchObject({
      race_key: { rich_text: [{ text: { content: RACE_KEY } }] },
      プロンプトの版: { rich_text: [{ text: { content: "1.1" } }] },
    });

    const deleted = mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1));
    expect(deleted).toEqual(expect.arrayContaining(["pred-block-1", "pred-block-2", "fact-block-1", "fact-block-2"]));

    const childLists = mock.calls.filter((call) => call.method === "GET" && call.url.includes("/children"));
    expect(childLists.some((call) => call.url.includes("start_cursor=cursor-2"))).toBe(true);
    expect(mock.calls.some((call) => call.method === "GET" && call.url.includes("/children"))).toBe(true);
    expect(mock.calls.filter((call) => call.url.includes("/children") && call.method === "GET").length).toBeGreaterThan(2);

    const appended = mock.calls.filter((call) => call.method === "PATCH" && call.url.includes("/children"));
    expect(appended.length).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(appended)).toContain("本線を更新");

    const relation = mock.calls.find(
      (call) => call.method === "PATCH" && call.url.endsWith("/pages/fact-page-old") && JSON.stringify(call.body).includes("一次予想ページ"),
    );
    expect(relation?.body.properties).toMatchObject({
      一次予想ページ: { relation: [{ id: "prediction-page-old" }] },
    });

    const kv = JSON.parse((await env.PIPELINE_KV.get(`notion:${RACE_KEY}`)) ?? "{}") as {
      prediction_page_id: string;
      fact_page_id: string;
    };
    expect(kv).toEqual({ prediction_page_id: "prediction-page-old", fact_page_id: "fact-page-old" });
  });

  it("アーカイブ済みページなら新規作成して KV を更新する", async () => {
    const env = await primedEnv();
    await writeJson(env.PIPELINE_KV, `notion:${RACE_KEY}`, {
      prediction_page_id: "prediction-page-archived",
      fact_page_id: "fact-page-archived",
    });
    const pages: Record<string, PageState> = {
      "prediction-page-archived": { id: "prediction-page-archived", archived: true, children: ["old-pred"] },
      "fact-page-archived": { id: "fact-page-archived", archived: true, children: ["old-fact"] },
    };
    const mock = installNotionMock(pages);
    let response: Response;
    try {
      response = await handlePredictions(
        new Request("https://example.test/predictions", {
          method: "POST",
          body: JSON.stringify(predictionBody()),
        }),
        env,
      );
    } finally {
      mock.restore();
    }

    expect(response.status).toBe(200);
    const saved = (await response.json()) as { notion_written: boolean; notion_mode: string };
    expect(saved.notion_written).toBe(true);
    expect(saved.notion_mode).toBe("created");
    expect(mock.calls.filter((call) => call.method === "POST" && call.url.endsWith("/pages"))).toHaveLength(2);
    expect(mock.calls.some((call) => call.method === "PATCH" && call.url.endsWith("/pages/prediction-page-archived"))).toBe(
      false,
    );

    const kv = JSON.parse((await env.PIPELINE_KV.get(`notion:${RACE_KEY}`)) ?? "{}") as {
      prediction_page_id: string;
      fact_page_id: string;
    };
    expect(kv).toEqual({ prediction_page_id: "prediction-page-new", fact_page_id: "fact-page-new" });
  });

  it("削除済みページ（404）なら新規作成する", async () => {
    const env = await primedEnv();
    await writeJson(env.PIPELINE_KV, `notion:${RACE_KEY}`, {
      prediction_page_id: "prediction-page-missing",
      fact_page_id: "fact-page-missing",
    });
    const mock = installNotionMock({});
    let response: Response;
    try {
      response = await handlePredictions(
        new Request("https://example.test/predictions", {
          method: "POST",
          body: JSON.stringify(predictionBody()),
        }),
        env,
      );
    } finally {
      mock.restore();
    }

    expect(response.status).toBe(200);
    const saved = (await response.json()) as { notion_written: boolean; notion_mode: string };
    expect(saved.notion_written).toBe(true);
    expect(saved.notion_mode).toBe("created");
    const kv = JSON.parse((await env.PIPELINE_KV.get(`notion:${RACE_KEY}`)) ?? "{}") as {
      prediction_page_id: string;
      fact_page_id: string;
    };
    expect(kv.prediction_page_id).toBe("prediction-page-new");
    expect(kv.fact_page_id).toBe("fact-page-new");
  });
});
