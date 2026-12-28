import type { Env, RaceQueueMessage } from "../src/env.ts";

export class MemoryKv {
  store = new Map<string, string>();
  ttls = new Map<string, number>();

  async get(key: string): Promise<string | null> {
    return this.store.get(key) ?? null;
  }

  async put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void> {
    this.store.set(key, value);
    if (options?.expirationTtl != null) this.ttls.set(key, options.expirationTtl);
    else this.ttls.delete(key);
  }
}

export class MemoryQueue {
  messages: RaceQueueMessage[] = [];
  delays: number[] = [];

  async send(body: RaceQueueMessage, options?: { delaySeconds?: number }): Promise<void> {
    this.messages.push(body);
    this.delays.push(options?.delaySeconds ?? 0);
  }

  async sendBatch(batch: Iterable<{ body: RaceQueueMessage }>): Promise<void> {
    for (const item of batch) this.messages.push(item.body);
  }
}

export function memoryEnv(overrides: Partial<Env> = {}): Env {
  const kv = new MemoryKv();
  const queue = new MemoryQueue();
  const env = {
    PIPELINE_KV: kv as unknown as KVNamespace,
    RACE_QUEUE: queue as unknown as Queue<RaceQueueMessage>,
    SELF: {
      fetch: async () =>
        Response.json({
          venues: [{ summary: "馬場[テスト] クッション値9.0", measuredAt: "12月26日7時00分" }],
        }),
    } as unknown as Fetcher,
    CF_ACCESS_TEAM_DOMAIN: "https://example.cloudflareaccess.com",
    CF_ACCESS_AUD: "test-aud",
    PREDICTION_TIMEOUT_SECONDS: "900",
    PREDICTION_MAX_ATTEMPTS: "3",
    COURSE_PROMPT_NAME: "course_system",
    PREDICTION_PROMPT_NAME: "primary",
    ...overrides,
  } as Env;
  (env as Env & { _kv: MemoryKv; _queue: MemoryQueue })._kv = kv;
  (env as Env & { _queue: MemoryQueue })._queue = queue;
  return env;
}
