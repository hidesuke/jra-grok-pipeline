import { describe, expect, it } from "vitest";
import { parseCourseStats } from "../src/courseStats.ts";
import { buildRaceCard } from "../src/raceCard.ts";

describe("コース成績の省略", () => {
  it("関連コースが無くても当該コースと当該競馬場を残す", () => {
    const parsed = parseCourseStats([
      {
        horse_name: "テストホースA",
        same_course: [1, 0, 0, 0, 0, 1],
        same_venue: [1, 1, 0, 0, 0, 2],
      },
    ]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.related_course).toBeNull();
    expect(parsed[0]?.same_course).toEqual([1, 0, 0, 0, 0, 1]);

    const card = buildRaceCard({
      raceKey: "20261227-06-11",
      race: { race_meeting_date: "2026-12-27", race_track: "中山", race_number: 11, race_name_main: "有馬記念" },
      entries: {
        columns: ["race_meeting_date", "race_number", "horse_number", "horse_name"],
        rows: [["2026-12-27", 11, 1, "テストホースA"]],
      },
      courseStats: parsed,
      jockeyTrainer: null,
      baba: null,
      courseFeature: null,
    });
    expect(card.markdown).toContain("当該コース:** (1,0,0,0,0,1)");
    expect(card.markdown).toContain("関連コース:** -");
    expect(card.markdown).toContain("当該競馬場:** (1,1,0,0,0,2)");
    expect(card.markdown).not.toContain("コース成績なし");
  });
});
