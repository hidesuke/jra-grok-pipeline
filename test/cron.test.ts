import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { writeGrokEnabled } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";

describe("cron", () => {
  it("金曜 16:45 JST に翌日の開催があればデータ取得 Webhook を叩く", async () => {
    const env = memoryEnv({
      GROK_DATA_WEBHOOK_URL: "https://example.test/data",
      GROK_DATA_WEBHOOK_KEY: "data-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const original = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      // 2026-12-26 は金曜。翌日 2026-12-27 は開催日。
      await worker.scheduled(
        { scheduledTime: Date.parse("2026-12-26T07:45:00Z"), cron: "45 7 * * FRI" } as ScheduledController,
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(fetchMock).toHaveBeenCalled();
    const init = (fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1];
    expect(init?.headers).toBeInstanceOf(Headers);
    expect((init?.headers as Headers).get("Authorization")).toBe("Bearer data-key");
    expect(JSON.parse(String(init?.body))).toMatchObject({
      type: "fetch_race_data",
      date: "2026-12-27",
      source: "cron",
    });
  });

  it("17:30 JST に未着なら data_missing を送る", async () => {
    const env = memoryEnv({
      NOTIFY_WEBHOOK_URL: "https://example.test/notify",
      NOTIFY_WEBHOOK_KEY: "notify-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const original = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await worker.scheduled(
        { scheduledTime: Date.parse("2026-12-26T08:30:00Z"), cron: "30 8 * * *" } as ScheduledController,
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    const payload = JSON.parse(String((fetchMock.mock.calls as unknown as Array<[string, RequestInit]>)[0]?.[1]?.body));
    expect(payload.type).toBe("data_missing");
    expect(payload.date).toBe("2026-12-27");
  });
});
