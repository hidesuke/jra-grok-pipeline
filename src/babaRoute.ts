import {
  buildLatestBaba,
  fetchBabaAndCourse,
  resolveVenueKey,
  selectMeasurement,
} from "./baba/jra.ts";
import { babaFailedPayload, postNotify } from "./notify.ts";
import type { Env } from "./env.ts";

function publicHeaders(contentType: string): HeadersInit {
  return {
    "Content-Type": contentType,
    "Cache-Control": "public, max-age=300",
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "X-Robots-Tag": "noindex, nofollow, noarchive",
  };
}

export function corsPreflight(): Response {
  return new Response(null, { status: 204, headers: publicHeaders("text/plain; charset=utf-8") });
}

function publicJson(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: publicHeaders("application/json; charset=utf-8"),
  });
}

async function fetchWithRetry(req: Request): Promise<Awaited<ReturnType<typeof fetchBabaAndCourse>>> {
  try {
    return await fetchBabaAndCourse(fetch, req);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/\b403\b/.test(message)) throw error;
    await new Promise((resolve) => setTimeout(resolve, 1500));
    return await fetchBabaAndCourse(fetch, req);
  }
}

/** GET /baba/latest。認証なし。失敗時は古い値を返さず 502。 */
export async function babaLatest(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const venue = url.searchParams.get("venue") || undefined;
  const format = (url.searchParams.get("format") || "json").toLowerCase();

  if (venue && !resolveVenueKey(venue)) {
    const body = { error: `unknown venue: ${venue}`, venues: [] as const };
    if (format === "text") {
      return new Response(`unknown venue: ${venue}\n`, { status: 400, headers: publicHeaders("text/plain; charset=utf-8") });
    }
    return publicJson(body, 400);
  }

  try {
    const { venues, courseByVenue } = await fetchWithRetry(req);
    const payload = buildLatestBaba(venues, courseByVenue, { venueFilter: venue });
    if (venue && payload.venues.length === 0) {
      const msg = `no baba data for venue: ${venue}`;
      if (format === "text") {
        return new Response(`${msg}\n`, { status: 404, headers: publicHeaders("text/plain; charset=utf-8") });
      }
      return publicJson({ error: msg, fetchedAt: payload.fetchedAt, text: "", venues: [] }, 404);
    }
    if (format === "text") {
      const body = payload.text ? `${payload.text}\n` : "";
      return new Response(body, { status: 200, headers: publicHeaders("text/plain; charset=utf-8") });
    }
    return publicJson(payload);
  } catch (error) {
    const msg = `baba fetch error: ${error}`;
    await postNotify(env, babaFailedPayload(msg));
    if (format === "text") {
      return new Response(`${msg}\n`, { status: 502, headers: publicHeaders("text/plain; charset=utf-8") });
    }
    return publicJson({ error: msg }, 502);
  }
}

/** GET /baba。認証なし。 */
export async function babaDebug(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const date = url.searchParams.get("date") || undefined;
  try {
    const { venues, courseByVenue } = await fetchWithRetry(req);
    const course = Object.fromEntries(courseByVenue);
    const selected = date
      ? venues.map((venue) => ({
          venueCode: venue.venueCode,
          venueName: venue.venueName,
          course: venue.venueCode ? courseByVenue.get(venue.venueCode) ?? null : null,
          ...(selectMeasurement(venues, venue.venueCode ?? "", date) ?? { measurement: null, exact: false }),
        }))
      : undefined;
    return Response.json({ fetchedAt: new Date().toISOString(), date: date ?? null, venues, course, selected });
  } catch (error) {
    const msg = `baba fetch error: ${error}`;
    await postNotify(env, babaFailedPayload(msg));
    return new Response(`${msg}\n`, { status: 502 });
  }
}

/** 馬柱用。fetch ハンドラの中、または SELF 経由で呼ぶ。 */
export async function loadBabaSummary(
  env: Env,
  venueCode: string,
  date: string,
): Promise<{ summary: string; measuredAt: string } | null> {
  const response = await env.SELF.fetch(`https://self.internal/baba/latest?venue=${encodeURIComponent(venueCode)}`);
  if (!response.ok) return null;
  const payload = (await response.json()) as {
    venues?: Array<{ summary?: string; measuredAt?: string }>;
  };
  const venue = payload.venues?.[0];
  if (!venue?.summary || !venue.measuredAt) return null;
  void date;
  return { summary: venue.summary, measuredAt: venue.measuredAt };
}
