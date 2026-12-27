import { describe, expect, it } from "vitest";
import { isIrregularMeeting, isMeetingDate } from "../src/schedules/index.ts";
import { raceKeyOf, parseRaceKey } from "../src/raceKey.ts";
import { courseCacheKey } from "../src/kvKeys.ts";

describe("開催表とキー", () => {
  it("2026-12-27 は中山の開催日", () => {
    expect(isMeetingDate("2026-12-27")).toBe(true);
  });

  it("2027-01-04 は変則開催", () => {
    expect(isIrregularMeeting("2027-01-04")).toBe(true);
    expect(isIrregularMeeting("2027-01-09")).toBe(false);
  });

  it("race_key は BASHIRA の race_id と同じ形", () => {
    expect(raceKeyOf("2026-12-27", "06", 11)).toBe("20261227-06-11");
    expect(parseRaceKey("20261227-06-11")).toEqual({ date: "2026-12-27", venueCode: "06", raceNo: 11 });
  });

  it("コースキャッシュのキー", () => {
    expect(courseCacheKey("1.2", "中山", "芝", 2500, "内")).toBe("course:1.2:中山:芝:2500:内");
  });
});
