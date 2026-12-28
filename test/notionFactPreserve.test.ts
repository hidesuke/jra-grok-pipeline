import { describe, expect, it } from "vitest";
import { NotionApiWriter, type FactWriteInput, type PredictionWriteInput } from "../src/notion.ts";
import { memoryEnv } from "./helpers.ts";

interface StoredBlock {
  id: string;
  type: string;
  text: string;
}

interface NotionCall {
  method: string;
  url: string;
  body: Record<string, unknown>;
  version: string;
}

const FACT_INPUT: FactWriteInput = {
  raceKey: "20261227-06-11",
  date: "2026-12-27",
  venue: "中山",
  raceNo: 11,
  markdown: "新しいファクト本文",
  source: "fixture",
  promptVersion: "1.0",
  model: "grok-fixture",
  fetchedAt: "2026-12-26T07:00:00Z",
};

const PREDICTION_INPUT: PredictionWriteInput = {
  raceKey: "20261227-06-11",
  raceName: "有馬記念",
  date: "2026-12-27",
  venue: "中山",
  raceNo: 11,
  markdown: [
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
  ].join("\n"),
  confidence: "B",
  upset: "中波乱",
  indexDistribution: "標準",
  pageUrl: null,
  factPageId: "fact-page",
};

function paragraph(id: string, text: string): StoredBlock {
  return { id, type: "paragraph", text };
}

function heading(id: string, type: "heading_1" | "heading_2" | "heading_3" | "heading_4", text: string): StoredBlock {
  return { id, type, text };
}

function blockPayload(block: StoredBlock): Record<string, unknown> {
  if (block.type.startsWith("heading_")) {
    return {
      id: block.id,
      type: block.type,
      [block.type]: { rich_text: [{ type: "text", plain_text: block.text, text: { content: block.text } }] },
    };
  }
  return {
    id: block.id,
    type: block.type,
    paragraph: { rich_text: [{ type: "text", plain_text: block.text, text: { content: block.text } }] },
  };
}

function createdText(block: Record<string, unknown>): { type: string; text: string } {
  const type = typeof block.type === "string" ? block.type : "paragraph";
  const payload = block[type];
  if (!payload || typeof payload !== "object") return { type, text: "" };
  const rich = (payload as { rich_text?: Array<{ plain_text?: string; text?: { content?: string } }> }).rich_text ?? [];
  const text = rich.map((item) => item.plain_text ?? item.text?.content ?? "").join("");
  return { type, text };
}

function installPageMock(pages: Record<string, StoredBlock[]>) {
  const calls: NotionCall[] = [];
  let created = 0;
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const headers = new Headers(init?.headers);
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    calls.push({ method, url, body, version: headers.get("Notion-Version") ?? "" });

    const pageMatch = url.match(/\/pages\/([^/?]+)$/);
    if (pageMatch && method === "PATCH") {
      return Response.json({ id: pageMatch[1], archived: false });
    }

    const childrenMatch = url.match(/\/blocks\/([^/?]+)\/children/);
    if (childrenMatch && method === "GET") {
      const pageId = childrenMatch[1] ?? "";
      const blocks = pages[pageId] ?? [];
      const params = new URL(url).searchParams;
      const pageSize = Number(params.get("page_size") ?? "100");
      const start = Number(params.get("start_cursor") ?? "0");
      const slice = blocks.slice(start, start + pageSize);
      const next = start + slice.length;
      return Response.json({
        results: slice.map(blockPayload),
        has_more: next < blocks.length,
        next_cursor: next < blocks.length ? String(next) : null,
      });
    }
    if (childrenMatch && method === "PATCH") {
      const pageId = childrenMatch[1] ?? "";
      const blocks = pages[pageId] ?? [];
      pages[pageId] = blocks;
      const children = Array.isArray(body.children) ? (body.children as Record<string, unknown>[]) : [];
      const inserted: StoredBlock[] = children.map((child) => {
        created += 1;
        const parsed = createdText(child);
        return { id: `new-block-${created}`, type: parsed.type, text: parsed.text };
      });
      const after = typeof body.after === "string" ? body.after : "";
      const position = body.position as { type?: string } | undefined;
      let index = blocks.length;
      if (position?.type === "start") index = 0;
      else if (after) {
        const found = blocks.findIndex((block) => block.id === after);
        index = found >= 0 ? found + 1 : blocks.length;
      }
      blocks.splice(index, 0, ...inserted);
      return Response.json({ results: inserted.map((block) => ({ id: block.id })) });
    }

    const deleteMatch = url.match(/\/blocks\/([^/?]+)$/);
    if (deleteMatch && method === "DELETE") {
      for (const pageId of Object.keys(pages)) {
        pages[pageId] = (pages[pageId] ?? []).filter((block) => block.id !== deleteMatch[1]);
      }
      return Response.json({ id: deleteMatch[1], archived: true });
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

function writerEnv() {
  const env = memoryEnv();
  env.NOTION_TOKEN = "test-token";
  env.NOTION_PREDICTION_DB_ID = "test-prediction-db";
  env.NOTION_FACT_DB_ID = "test-fact-db";
  return env;
}

describe("ファクトページの朝オッズ保全", () => {
  it("見出しが無いときは全部消して書き直す", async () => {
    const env = writerEnv();
    const pages = {
      "fact-page": [paragraph("old-1", "古い本文1"), paragraph("old-2", "古い本文2")],
    };
    const mock = installPageMock(pages);
    try {
      await new NotionApiWriter(env).updateFacts("fact-page", FACT_INPUT);
    } finally {
      mock.restore();
    }

    expect(pages["fact-page"]?.map((block) => block.id)).toEqual(["new-block-1"]);
    expect(pages["fact-page"]?.[0]?.text).toBe("新しいファクト本文");
    const deleted = mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1));
    expect(deleted).toEqual(["old-1", "old-2"]);
    expect(mock.calls.some((call) => call.method === "PATCH" && call.body.after)).toBe(false);
  });

  it("朝の単勝オッズ見出し以降は残し、新しい本文をその前へ入れる", async () => {
    const env = writerEnv();
    const pages = {
      "fact-page": [
        paragraph("old-1", "古い本文"),
        heading("odds-heading", "heading_2", "  朝の単勝オッズ  "),
        paragraph("odds-note", "1番 2.4"),
        paragraph("odds-table", "表"),
      ],
    };
    const mock = installPageMock(pages);
    try {
      await new NotionApiWriter(env).updateFacts("fact-page", FACT_INPUT);
    } finally {
      mock.restore();
    }

    expect(pages["fact-page"]?.map((block) => block.id)).toEqual(["new-block-1", "odds-heading", "odds-note", "odds-table"]);
    expect(pages["fact-page"]?.map((block) => block.text)).toEqual([
      "新しいファクト本文",
      "  朝の単勝オッズ  ",
      "1番 2.4",
      "表",
    ]);
    const deleted = mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1));
    expect(deleted).toEqual(["old-1"]);
    const insert = mock.calls.find((call) => call.method === "PATCH" && call.url.includes("/children"));
    expect(insert?.body.after).toBe("old-1");
    expect(insert?.version).toBe("2022-06-28");
  });

  it("見出しが先頭なら先頭挿入で順番を保つ", async () => {
    const env = writerEnv();
    const pages = {
      "fact-page": [heading("odds-heading", "heading_1", "朝の単勝オッズ"), paragraph("odds-note", "1番 3.1")],
    };
    const mock = installPageMock(pages);
    try {
      await new NotionApiWriter(env).updateFacts("fact-page", FACT_INPUT);
    } finally {
      mock.restore();
    }

    expect(pages["fact-page"]?.map((block) => block.id)).toEqual(["new-block-1", "odds-heading", "odds-note"]);
    const insert = mock.calls.find((call) => call.method === "PATCH" && call.url.includes("/children"));
    expect(insert?.body.position).toEqual({ type: "start" });
    expect(insert?.version).toBe("2026-03-11");
    expect(mock.calls.filter((call) => call.method === "DELETE")).toHaveLength(0);
  });

  it("100 ブロックを超えても見出しを見つけて残す", async () => {
    const env = writerEnv();
    const prefix = Array.from({ length: 101 }, (_, index) => paragraph(`old-${index + 1}`, `旧${index + 1}`));
    const pages = {
      "fact-page": [...prefix, heading("odds-heading", "heading_3", "朝の単勝オッズ"), paragraph("odds-note", "2番 5.0")],
    };
    const mock = installPageMock(pages);
    try {
      await new NotionApiWriter(env).updateFacts("fact-page", FACT_INPUT);
    } finally {
      mock.restore();
    }

    expect(pages["fact-page"]?.map((block) => block.id)).toEqual(["new-block-1", "odds-heading", "odds-note"]);
    const lists = mock.calls.filter((call) => call.method === "GET" && call.url.includes("/children"));
    expect(lists.some((call) => call.url.includes("start_cursor=100"))).toBe(true);
    const deleted = mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1));
    expect(deleted).toHaveLength(101);
    expect(deleted).not.toContain("odds-heading");
    expect(deleted).not.toContain("odds-note");
    const insert = mock.calls.find((call) => call.method === "PATCH" && call.url.includes("/children"));
    expect(insert?.body.after).toBe("old-101");
  });

  it("新しい本文が 100 ブロックを超えても見出しの前に順に入る", async () => {
    const env = writerEnv();
    const pages = {
      "fact-page": [
        paragraph("old-1", "古い本文"),
        heading("odds-heading", "heading_2", "朝の単勝オッズ"),
        paragraph("odds-note", "1番 2.4"),
      ],
    };
    const mock = installPageMock(pages);
    const markdown = Array.from({ length: 101 }, (_, index) => `新${index + 1}`).join("\n\n");
    try {
      await new NotionApiWriter(env).updateFacts("fact-page", { ...FACT_INPUT, markdown });
    } finally {
      mock.restore();
    }

    const ids = pages["fact-page"]?.map((block) => block.id) ?? [];
    expect(ids.slice(0, 101)).toEqual(Array.from({ length: 101 }, (_, index) => `new-block-${index + 1}`));
    expect(ids.slice(101)).toEqual(["odds-heading", "odds-note"]);
    const inserts = mock.calls.filter((call) => call.method === "PATCH" && call.url.includes("/children"));
    expect(inserts).toHaveLength(2);
    expect(inserts[0]?.body.after).toBe("old-1");
    expect(inserts[1]?.body.after).toBe("new-block-100");
  });

  it("予想ページは見出しがあっても全部消して書き直す", async () => {
    const env = writerEnv();
    const pages = {
      "prediction-page": [
        paragraph("pred-old", "古い予想"),
        heading("odds-heading", "heading_2", "朝の単勝オッズ"),
        paragraph("odds-note", "残さない"),
      ],
    };
    const mock = installPageMock(pages);
    try {
      await new NotionApiWriter(env).updatePrediction("prediction-page", PREDICTION_INPUT);
    } finally {
      mock.restore();
    }

    const ids = pages["prediction-page"]?.map((block) => block.id) ?? [];
    expect(ids).not.toContain("pred-old");
    expect(ids).not.toContain("odds-heading");
    expect(ids).not.toContain("odds-note");
    expect(ids.length).toBeGreaterThan(0);
    const deleted = mock.calls.filter((call) => call.method === "DELETE").map((call) => call.url.split("/").at(-1));
    expect(deleted).toEqual(["pred-old", "odds-heading", "odds-note"]);
  });
});
