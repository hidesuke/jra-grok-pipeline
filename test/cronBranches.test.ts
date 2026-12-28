import { describe, expect, it, vi } from "vitest";
import worker from "../src/index.ts";
import { writeGrokEnabled } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";

describe("cron の分岐", () => {
  it("翌日が開催日でなければキックしない", async () => {
    const env = memoryEnv({
      GROK_DATA_WEBHOOK_URL: "https://example.test/data",
      GROK_DATA_WEBHOOK_KEY: "data-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const original = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await worker.scheduled(
        { scheduledTime: Date.parse("2026-12-27T07:45:00Z"), cron: "45 7 * * SUN" } as ScheduledController,
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("grok_enabled が false ならキックしない", async () => {
    const env = memoryEnv({
      GROK_DATA_WEBHOOK_URL: "https://example.test/data",
      GROK_DATA_WEBHOOK_KEY: "data-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, false);
    const fetchMock = vi.fn(async () => new Response(null, { status: 204 }));
    const original = globalThis.fetch;
    globalThis.fetch = fetchMock as unknown as typeof fetch;
    try {
      await worker.scheduled(
        { scheduledTime: Date.parse("2026-12-26T07:45:00Z"), cron: "45 7 * * SAT" } as ScheduledController,
        env,
      );
    } finally {
      globalThis.fetch = original;
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("17:30 に取り込み済みなら通知しない", async () => {
    const env = memoryEnv({
      NOTIFY_WEBHOOK_URL: "https://example.test/notify",
      NOTIFY_WEBHOOK_KEY: "notify-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, true);
    await env.PIPELINE_KV.put("ingest:2026-12-27", JSON.stringify({ ingested_at: "2026-12-26T07:50:00Z" }));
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
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("17:30 でも grok_enabled が false なら見張らない", async () => {
    const env = memoryEnv({
      NOTIFY_WEBHOOK_URL: "https://example.test/notify",
      NOTIFY_WEBHOOK_KEY: "notify-key",
    });
    await writeGrokEnabled(env.PIPELINE_KV, false);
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
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
