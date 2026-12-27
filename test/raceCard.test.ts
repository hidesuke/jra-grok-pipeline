import { describe, expect, it } from "vitest";
import { buildRaceCard } from "../src/raceCard.ts";

describe("馬柱の欠けた項目", () => {
  it("血統や通算が無くても落ちない", () => {
    const card = buildRaceCard({
      raceKey: "20261227-06-11",
      race: {
        race_meeting_date: "2026-12-27",
        race_track: "中山",
        race_number: 11,
        race_name_main: "有馬記念",
      },
      entries: {
        columns: ["race_meeting_date", "race_number", "horse_number", "horse_name"],
        rows: [["2026-12-27", 11, 1, "テストホースA"]],
      },
      courseStats: [],
      jockeyTrainer: null,
      baba: null,
      courseFeature: null,
    });
    expect(card.markdown).toContain("テストホースA");
    expect(card.markdown).toContain("斤量種別: -");
    expect(card.markdown).toContain("コース成績なし");
  });
});
