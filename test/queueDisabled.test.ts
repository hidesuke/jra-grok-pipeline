import { describe, expect, it } from "vitest";
import { processRaceMessage } from "../src/pipeline.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv, type MemoryQueue } from "./helpers.ts";

describe("無効と読めたキュー", () => {
  it("捨てずに遅らせて積み直し、理由を残す", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, false);
    await writeJson(env.PIPELINE_KV, "job:20261227-06-11", {
      race_key: "20261227-06-11",
      date: "2026-12-27",
      status: "queued",
      attempts: 0,
      dispatched_at: null,
      completed_at: null,
      last_error: null,
    });

    const result = await processRaceMessage(env, "20261227-06-11");
    expect(result).toBe("ack");
    const job = JSON.parse((await env.PIPELINE_KV.get("job:20261227-06-11")) ?? "{}") as {
      status: string;
      last_error: string;
      disabled_retries: number;
    };
    expect(job.status).toBe("queued");
    expect(job.last_error).toBe("grok_disabled_waiting");
    expect(job.disabled_retries).toBe(1);
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([{ race_key: "20261227-06-11" }]);
    expect(queue.delays).toEqual([90]);
  });

  it("上限を超えたら grok_disabled を残す", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, false);
    await writeJson(env.PIPELINE_KV, "job:20261227-06-11", {
      race_key: "20261227-06-11",
      date: "2026-12-27",
      status: "queued",
      attempts: 0,
      dispatched_at: null,
      completed_at: null,
      last_error: "grok_disabled_waiting",
      disabled_retries: 5,
    });
    await processRaceMessage(env, "20261227-06-11");
    const job = JSON.parse((await env.PIPELINE_KV.get("job:20261227-06-11")) ?? "{}") as { last_error: string };
    expect(job.last_error).toBe("grok_disabled");
    const queue = (env as typeof env & { _queue: MemoryQueue })._queue;
    expect(queue.messages).toEqual([]);
  });
});
