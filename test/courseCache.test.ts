import { describe, expect, it } from "vitest";
import { handleCourseFeatures } from "../src/pipeline.ts";
import { COURSE_CACHE_TTL_SECONDS, courseCacheKey } from "../src/kvKeys.ts";
import { memoryEnv, type MemoryKv } from "./helpers.ts";

describe("コースキャッシュのキーと TTL", () => {
  it("PUT した特徴を同じキーで読め、TTL は 90 日", async () => {
    const env = memoryEnv();
    const put = await handleCourseFeatures(
      new Request("https://example.test/course-features", {
        method: "PUT",
        body: JSON.stringify({
          prompt_version: "1.0",
          venue: "中山",
          surface: "芝",
          distance: 2500,
          course_side: "内",
          text: "直線が長い",
        }),
      }),
      env,
    );
    expect(put.status).toBe(200);
    const saved = (await put.json()) as { ok: boolean; key: string; ttl_seconds: number };
    expect(saved).toMatchObject({
      ok: true,
      key: "course:1.0:中山:芝:2500:内",
      ttl_seconds: 90 * 24 * 60 * 60,
    });
    expect(saved.ttl_seconds).toBe(COURSE_CACHE_TTL_SECONDS);
    expect(courseCacheKey("1.0", "中山", "芝", 2500, "内")).toBe(saved.key);

    const kv = (env as typeof env & { _kv: MemoryKv })._kv;
    expect(kv.ttls.get(saved.key)).toBe(COURSE_CACHE_TTL_SECONDS);

    const hit = await handleCourseFeatures(
      new Request(
        "https://example.test/course-features?prompt_version=1.0&venue=中山&surface=芝&distance=2500&course_side=内",
      ),
      env,
    );
    expect(await hit.json()).toMatchObject({ hit: true, key: saved.key, text: "直線が長い" });

    const miss = await handleCourseFeatures(
      new Request(
        "https://example.test/course-features?prompt_version=1.0&venue=中山&surface=芝&distance=2500&course_side=外",
      ),
      env,
    );
    expect(await miss.json()).toEqual({
      hit: false,
      key: "course:1.0:中山:芝:2500:外",
    });
  });
});
