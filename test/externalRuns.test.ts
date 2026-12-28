import { describe, expect, it } from "vitest";
import { parseExternalRuns } from "../src/externalRuns.ts";
import { handleIngest, handleRaceCard } from "../src/pipeline.ts";
import { buildRaceCard } from "../src/raceCard.ts";
import { writeJson } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";
import { readFileSync } from "node:fs";

const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/arima-2026-12-27.json", import.meta.url).pathname, "utf8"),
) as Record<string, unknown>;

describe("海外成績の取り込み", () => {
  it("型が違う要素は捨て、走は新しい順で最大10件にする", () => {
    const runs = Array.from({ length: 12 }, (_, index) => ({
      date: `2025-01-${String(index + 1).padStart(2, "0")}`,
      track: "テスト場",
      finish: index + 1,
    }));
    const parsed = parseExternalRuns([
      { horse_name: "テストホース海外", runs: [...runs, "bad", { date: 1 }] },
      { horse_name: 1, runs: [] },
      "skip",
      {
        horse_name: "テストホース海外2",
        career: { starts: "x", record: [1, 0, 0, 0] },
        pedigree: { sire: "テスト父", dam: 3 },
        sources: ["https://example.test/overseas", 9],
      },
    ]);
    expect(parsed).toHaveLength(2);
    expect(parsed[0]?.runs).toHaveLength(10);
    expect(parsed[0]?.runs[0]?.date).toBe("2025-01-12");
    expect(parsed[0]?.runs.at(-1)?.date).toBe("2025-01-03");
    expect(parsed[1]?.career).toEqual({ starts: null, record: [1, 0, 0, 0] });
    expect(parsed[1]?.pedigree).toEqual({ sire: "テスト父" });
    expect(parsed[1]?.sources).toEqual(["https://example.test/overseas"]);
  });
});

describe("馬柱の海外成績", () => {
  it("重複日は BASHIRA を残し、空の血統と通算を Web 調査で補う", () => {
    const card = buildRaceCard({
      raceKey: "20261227-06-11",
      race: {
        race_meeting_date: "2026-12-27",
        race_track: "中山",
        race_number: 11,
        race_name_main: "有馬記念",
      },
      entries: {
        columns: ["race_meeting_date", "race_number", "horse_number", "horse_name", "sire_name", "dam_name", "broodmare_sire_name"],
        rows: [
          ["2026-12-27", 11, 1, "テストホース海外", null, "既存の母", null],
          ["2025-07-26", 1, 1, "テストホース海外", null, "既存の母", null],
        ],
      },
      courseStats: [],
      externalRuns: [
        {
          horse_name: "テストホース海外",
          trainer_country: "フランス",
          pedigree: { sire: "テスト父", dam: "テスト母", broodmare_sire: "テスト母父" },
          career: { starts: 20, record: [8, 3, 2, 7] },
          runs: [
            { date: "2025-07-26", track: "重複場", race_name: "重複レース", finish: 2 },
            { date: "2025-06-01", country: "イギリス", track: "アスコット", race_name: "テスト国際G1", grade: "G1", finish: 1 },
          ],
          sources: ["https://example.test/overseas"],
          note: "補足あり",
        },
      ],
      jockeyTrainer: null,
      baba: null,
      courseFeature: null,
    });
    expect(card.markdown).toContain("テスト父（Web調査）");
    expect(card.markdown).toContain("既存の母");
    expect(card.markdown).not.toContain("テスト母（Web調査）");
    expect(card.markdown).toContain("テスト母父（Web調査）");
    expect(card.markdown).toContain("海外含む通算（Web調査）: 8-3-2-7 / 出走20");
    expect(card.markdown).toContain("海外成績（Web調査）");
    expect(card.markdown).toContain("テスト国際G1");
    expect(card.markdown).not.toContain("重複レース");
    expect(card.markdown).toContain("出典: https://example.test/overseas");
    expect(card.markdown).toContain("補足: 補足あり");
  });

  it("ingest した海外成績が馬柱とファクト本文に入る", async () => {
    const env = memoryEnv();
    const body = {
      ...fixture,
      external_runs: {
        "20261227-06-11": [
          {
            horse_name: "テストホースA",
            career: { starts: 4, record: [1, 1, 0, 2] },
            runs: [{ date: "2025-05-01", country: "フランス", track: "テスト海外場", race_name: "テスト海外賞", finish: 1 }],
            sources: ["https://example.test/overseas"],
          },
          { horse_name: 12 },
        ],
      },
    };
    const ingest = await handleIngest(
      new Request("https://example.test/ingest", { method: "POST", body: JSON.stringify(body) }),
      env,
    );
    expect(ingest.status).toBe(200);
    await writeJson(env.PIPELINE_KV, "prompt:course_system", {
      name: "course_system",
      version: "1.0",
      body: "コースを説明する",
      updated_at: "2026-12-26T00:00:00Z",
    });
    const card = await handleRaceCard(new Request("https://example.test/race-card?race_key=20261227-06-11"), env);
    expect(card.status).toBe(200);
    const markdown = ((await card.json()) as { markdown: string }).markdown;
    expect(markdown).toContain("海外成績（Web調査）");
    expect(markdown).toContain("テスト海外賞");
    expect(markdown).toContain("海外含む通算（Web調査）");
    const saved = JSON.parse((await env.PIPELINE_KV.get("card:20261227-06-11")) ?? "{}") as { fact_markdown?: string };
    expect(saved.fact_markdown).toContain("テスト海外賞");
    expect(saved.fact_markdown).toContain("出典: https://example.test/overseas");
  });
});
