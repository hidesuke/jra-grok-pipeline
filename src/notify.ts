import type { Env } from "./env.ts";
import { formatJstNow } from "./time.ts";

const PIPELINE = "jra-grok-pipeline";
const NOTIFY_TIMEOUT_MS = 10_000;
const ERROR_MAX_CHARS = 240;

export type NotifyType = "race_failed" | "data_missing" | "baba_failed";

export interface NotifyPayload {
  type: NotifyType;
  pipeline: typeof PIPELINE;
  race_key?: string;
  date?: string;
  attempts?: number;
  error: string;
  occurred_at_jst: string;
  test?: true;
}

function shortError(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= ERROR_MAX_CHARS) return flat;
  return `${flat.slice(0, ERROR_MAX_CHARS - 3)}...`;
}

function webhookHeaders(key: string | undefined): Headers {
  const headers = new Headers();
  headers.set("content-type", "application/json");
  const secret = key?.trim() ?? "";
  if (secret) headers.set("Authorization", `Bearer ${secret}`);
  return headers;
}

async function postJson(
  url: string,
  key: string | undefined,
  payload: unknown,
  fetchImpl: typeof fetch,
): Promise<{ sent: boolean; status: number | null }> {
  try {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: webhookHeaders(key),
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(NOTIFY_TIMEOUT_MS),
    });
    try {
      await response.body?.cancel();
    } catch {
      // 本文は読まない
    }
    return { sent: response.ok, status: response.status };
  } catch {
    return { sent: false, status: null };
  }
}

/** 通知の失敗は投げない。URL とキーはログに出さない。 */
export async function postNotify(
  env: Env,
  payload: NotifyPayload,
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  const url = env.NOTIFY_WEBHOOK_URL?.trim() ?? "";
  if (!url) {
    console.warn(JSON.stringify({ event: "notify_skipped", type: payload.type }));
    return false;
  }
  const result = await postJson(url, env.NOTIFY_WEBHOOK_KEY, payload, fetchImpl);
  const line = JSON.stringify({
    event: result.sent ? "notify_sent" : "notify_failed",
    type: payload.type,
    status: result.status,
  });
  if (result.sent) console.log(line);
  else console.error(line);
  return result.sent;
}

export function raceFailedPayload(input: {
  raceKey: string;
  attempts: number;
  error: string;
  now?: Date;
}): NotifyPayload {
  return {
    type: "race_failed",
    pipeline: PIPELINE,
    race_key: input.raceKey,
    attempts: input.attempts,
    error: shortError(input.error),
    occurred_at_jst: formatJstNow(input.now ?? new Date()),
  };
}

export function dataMissingPayload(date: string, now = new Date()): NotifyPayload {
  return {
    type: "data_missing",
    pipeline: PIPELINE,
    date,
    error: "17:30 JST になっても取り込みデータが届いていません",
    occurred_at_jst: formatJstNow(now),
  };
}

export function babaFailedPayload(error: string, now = new Date()): NotifyPayload {
  return {
    type: "baba_failed",
    pipeline: PIPELINE,
    error: shortError(error),
    occurred_at_jst: formatJstNow(now),
  };
}

export async function postGrokWebhook(
  url: string | undefined,
  key: string | undefined,
  payload: unknown,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; status: number | null }> {
  const target = url?.trim() ?? "";
  if (!target) return { ok: false, status: null };
  const result = await postJson(target, key, payload, fetchImpl);
  return { ok: result.sent, status: result.status };
}
