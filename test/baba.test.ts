import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import worker from "../src/index.ts";
import { memoryEnv } from "./helpers.ts";

const cushion = readFileSync(new URL("./fixtures/baba-cushion.html", import.meta.url).pathname);
const moist = readFileSync(new URL("./fixtures/baba-moist.html", import.meta.url).pathname);
const index = readFileSync(new URL("./fixtures/baba-index.html", import.meta.url).pathname);

function sjisResponse(bytes: Buffer): Response {
  return new Response(Uint8Array.from(bytes), { status: 200, headers: { "content-type": "text/html" } });
}

function installBabaFetch(options?: { fail?: boolean }) {
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/cdn-cgi/trace")) return new Response("colo=NRT\nloc=JP\n", { status: 200 });
    if (options?.fail) return new Response("denied", { status: 500 });
    if (url.includes("_data_cushion.html")) return sjisResponse(cushion);
    if (url.includes("_data_moist.html")) return sjisResponse(moist);
    if (url.includes("/keiba/baba/index")) return sjisResponse(index);
    return new Response("unexpected", { status: 500 });
  }) as typeof fetch;
  return () => {
    globalThis.fetch = original;
  };
}

describe("/baba 系", () => {
  it("GET /baba/latest は認証なしで最新の馬場を返す", async () => {
    const restore = installBabaFetch();
    try {
      const response = await worker.fetch(new Request("https://example.test/baba/latest?venue=06"), memoryEnv());
      expect(response.status).toBe(200);
      expect(response.headers.get("Access-Control-Allow-Origin")).toBe("*");
      const body = (await response.json()) as {
        venues: Array<{ venueCode: string; venueName: string; cushion: number; summary: string }>;
        text: string;
      };
      expect(body.venues).toHaveLength(1);
      expect(body.venues[0]).toMatchObject({ venueCode: "06", venueName: "中山", cushion: 9.2 });
      expect(body.venues[0]?.summary).toContain("クッション値9.2");
      expect(body.text).toContain("中山");
    } finally {
      restore();
    }
  });

  it("未知の場は 400、無い場は 404", async () => {
    const restore = installBabaFetch();
    try {
      const unknown = await worker.fetch(new Request("https://example.test/baba/latest?venue=不明場"), memoryEnv());
      expect(unknown.status).toBe(400);
      const missing = await worker.fetch(new Request("https://example.test/baba/latest?venue=東京"), memoryEnv());
      expect(missing.status).toBe(404);
    } finally {
      restore();
    }
  });

  it("GET /baba は計測一覧を返し、OPTIONS は CORS を返す", async () => {
    const restore = installBabaFetch();
    try {
      const debug = await worker.fetch(new Request("https://example.test/baba?date=2026-12-27"), memoryEnv());
      expect(debug.status).toBe(200);
      const body = (await debug.json()) as { date: string; venues: Array<{ venueName: string }>; selected: unknown[] };
      expect(body.date).toBe("2026-12-27");
      expect(body.venues[0]?.venueName).toBe("中山");
      expect(body.selected.length).toBeGreaterThan(0);

      const preflight = await worker.fetch(
        new Request("https://example.test/baba/latest", { method: "OPTIONS" }),
        memoryEnv(),
      );
      expect(preflight.status).toBe(204);
    } finally {
      restore();
    }
  });

  it("取得に失敗したら 502 で、古い値は返さない", async () => {
    const restore = installBabaFetch({ fail: true });
    const env = memoryEnv({
      NOTIFY_WEBHOOK_URL: "https://example.test/notify",
      NOTIFY_WEBHOOK_KEY: "notify-key",
    });
    try {
      const latest = await worker.fetch(new Request("https://example.test/baba/latest"), env);
      expect(latest.status).toBe(502);
      const debug = await worker.fetch(new Request("https://example.test/baba"), env);
      expect(debug.status).toBe(502);
    } finally {
      restore();
    }
  });

  it("許可していないメソッドは 405", async () => {
    const latest = await worker.fetch(new Request("https://example.test/baba/latest", { method: "POST" }), memoryEnv());
    expect(latest.status).toBe(405);
    const debug = await worker.fetch(new Request("https://example.test/baba", { method: "POST" }), memoryEnv());
    expect(debug.status).toBe(405);
  });
});
