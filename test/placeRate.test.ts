import { describe, expect, it, vi } from "vitest";
import { handlePredictions } from "../src/pipeline.ts";
import {
  DEFAULT_PLACE_RATE_BETA,
  PLACE_RATE_NOTE,
  annotatePlaceRatesInMarkdown,
  annotatePredictionMarkdown,
  fieldFromEntries,
  formatPlaceRatePercent,
  placeProbabilities,
  readPlaceRateBeta,
  top2Probabilities,
  top3Probabilities,
  winProbabilities,
} from "../src/placeRate.ts";
import { entriesKey } from "../src/kvKeys.ts";
import { writeGrokEnabled, writeJson } from "../src/store.ts";
import { memoryEnv } from "./helpers.ts";

const RACE_KEY = "20261227-06-11";
const UNKNOWN_FIELD = { scratchesKnown: false, scratched: new Set<number>(), starters: new Set<number>() };

function horseHeading(
  rank: number,
  horseNumber: number,
  name: string,
  index: number,
  extra = "",
): string {
  return `#### ${rank}位 ${horseNumber} ${name}（騎手${horseNumber}・58.0kg） ${index}点${extra}`;
}

function rankingMarkdown(horses: Array<{ number: number; name: string; index: number; extra?: string }>, extras: string[] = []): string {
  return [
    "## レース情報",
    "有馬記念",
    "## レース総合判定",
    "本線",
    "## 競馬新聞風印予想",
    "◎1",
    "## 買い目推奨・馬券戦術",
    "1-2-3",
    "## 予想の観点・注目ポイント",
    "先行",
    "## 関連コース",
    "東京芝",
    "## 展開予想",
    "平均",
    "## 指数ランキングと短評",
    "> **【指数サマリー】** 最高指数: テスト",
    "```mermaid",
    "xychart-beta",
    "  title 指数",
    "```",
    ...horses.map((horse, i) => horseHeading(i + 1, horse.number, horse.name, horse.index, horse.extra ?? "")),
    ...extras,
    "---",
    "## 版のフッター",
    "プロンプト 1.0",
  ].join("\n");
}

function horsesOf(count: number, indexes?: number[]): Array<{ number: number; name: string; index: number; extra?: string }> {
  return Array.from({ length: count }, (_, i) => ({
    number: i + 1,
    name: `テストホース${i + 1}`,
    index: indexes?.[i] ?? 90 - i,
    extra: i === 0 ? " 単勝 3.1 👑特出" : i === count - 1 ? " ★注目穴" : "",
  }));
}

function sum(values: number[]): number {
  return values.reduce((total, value) => total + value, 0);
}

function entriesTable(
  rows: Array<{ horse_number: number; race_abnormality?: string | null }>,
  options?: { abnormalityColumn?: boolean },
) {
  const abnormalityColumn = options?.abnormalityColumn !== false;
  const columns = abnormalityColumn
    ? ["race_meeting_date", "race_number", "horse_number", "horse_name", "race_abnormality"]
    : ["race_meeting_date", "race_number", "horse_number", "horse_name"];
  return {
    columns,
    rows: rows.map((row) =>
      abnormalityColumn
        ? ["2026-12-27", 11, row.horse_number, `テストホース${row.horse_number}`, row.race_abnormality ?? "異常なし"]
        : ["2026-12-27", 11, row.horse_number, `テストホース${row.horse_number}`],
    ),
  };
}

describe("複勝率の計算", () => {
  it("勝率の合計は 1", () => {
    const wins = winProbabilities([92, 80, 70, 60, 50, 40, 30, 20], DEFAULT_PLACE_RATE_BETA);
    expect(sum(wins)).toBeCloseTo(1, 12);
  });

  it("8 頭以上の 3 着内確率の合計は 3。一様なら各馬 3/N", () => {
    const n = 10;
    const places = top3Probabilities(Array.from({ length: n }, () => 1 / n));
    expect(sum(places)).toBeCloseTo(3, 10);
    for (const value of places) expect(value).toBeCloseTo(3 / n, 10);

    const fromIndex = placeProbabilities(Array.from({ length: n }, () => 70), DEFAULT_PLACE_RATE_BETA);
    expect(fromIndex).not.toBeNull();
    expect(sum(fromIndex ?? [])).toBeCloseTo(3, 10);
    for (const value of fromIndex ?? []) expect(value).toBeCloseTo(3 / n, 10);
  });

  it("5〜7 頭の 2 着内確率の合計は 2。一様なら各馬 2/N", () => {
    for (const n of [5, 6, 7]) {
      const places = top2Probabilities(Array.from({ length: n }, () => 1 / n));
      expect(sum(places)).toBeCloseTo(2, 10);
      for (const value of places) expect(value).toBeCloseTo(2 / n, 10);

      const fromIndex = placeProbabilities(Array.from({ length: n }, () => 70), DEFAULT_PLACE_RATE_BETA);
      expect(fromIndex).not.toBeNull();
      expect(sum(fromIndex ?? [])).toBeCloseTo(2, 10);
      for (const value of fromIndex ?? []) expect(value).toBeCloseTo(2 / n, 10);
    }
  });

  it("4 頭以下は複勝率を返さない", () => {
    expect(placeProbabilities([90, 80, 70, 60], DEFAULT_PLACE_RATE_BETA)).toBeNull();
  });

  it("指数が高い馬ほど複勝率も高い", () => {
    const places = placeProbabilities([92, 80, 70, 60, 50, 40, 30, 20], DEFAULT_PLACE_RATE_BETA) ?? [];
    for (let i = 1; i < places.length; i++) {
      expect(places[i - 1]).toBeGreaterThan(places[i] ?? 0);
    }
  });
});

describe("見出しへの複勝率の併記", () => {
  it("「N点」の直後に整数％を入れ、注記をサマリーの直後へ足す", () => {
    const markdown = rankingMarkdown([
      { number: 7, name: "ファイアンクランツ", index: 92, extra: " 単勝 3.1 👑特出" },
      ...horsesOf(7).map((horse) => ({ ...horse, number: horse.number + 7 })),
    ]);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toContain(PLACE_RATE_NOTE);
    const summaryAt = annotated.indexOf("> **【指数サマリー】**");
    const noteAt = annotated.indexOf(PLACE_RATE_NOTE);
    expect(noteAt).toBeGreaterThan(summaryAt);
    expect(annotated.slice(summaryAt, noteAt)).not.toContain("####");

    const places = placeProbabilities([92, 90, 89, 88, 87, 86, 85, 84], DEFAULT_PLACE_RATE_BETA) ?? [];
    const firstPercent = formatPlaceRatePercent(places[0] ?? 0);
    expect(annotated).toContain(
      `#### 1位 7 ファイアンクランツ（騎手7・58.0kg） 92点・複勝率 ${firstPercent}% 単勝 3.1 👑特出`,
    );
    expect(annotated).toContain("```mermaid");
    expect(annotated).toContain("## 展開予想\n平均");
    expect(annotated).toContain("## 買い目推奨・馬券戦術\n1-2-3");
  });

  it("5〜7 頭でも表示名は複勝率で、2 着内確率を使う", () => {
    const indexes = [90, 80, 70, 60, 50, 40];
    const markdown = rankingMarkdown(horsesOf(6, indexes));
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    const places = placeProbabilities(indexes, DEFAULT_PLACE_RATE_BETA) ?? [];
    expect(sum(places)).toBeCloseTo(2, 10);
    expect(annotated).toContain(`90点・複勝率 ${formatPlaceRatePercent(places[0] ?? 0)}%`);
    expect(annotated).toContain(PLACE_RATE_NOTE);
  });

  it("4 頭以下は何も併記しない", () => {
    const markdown = rankingMarkdown(horsesOf(4));
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toBe(markdown);
    expect(annotated).not.toContain("複勝率");
  });

  it("両方の印が付いた見出しも併記し、印はそのまま残す", () => {
    const horses = horsesOf(8);
    horses[0] = { ...horses[0]!, extra: " 単勝 3.1 👑特出 ★注目穴" };
    const markdown = rankingMarkdown(horses);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    const places = placeProbabilities(
      horses.map((horse) => horse.index),
      DEFAULT_PLACE_RATE_BETA,
    ) ?? [];
    expect(annotated).toContain(
      `90点・複勝率 ${formatPlaceRatePercent(places[0] ?? 0)}% 単勝 3.1 👑特出 ★注目穴`,
    );
    expect(annotated).toContain(PLACE_RATE_NOTE);
  });

  it("行末の空白があっても併記し、空白は残す", () => {
    const markdown = rankingMarkdown(horsesOf(8)).replace(
      "#### 1位 1 テストホース1（騎手1・58.0kg） 90点 単勝 3.1 👑特出",
      "#### 1位 1 テストホース1（騎手1・58.0kg） 90点 単勝 3.1 👑特出  ",
    );
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toMatch(/90点・複勝率 \d+% 単勝 3\.1 👑特出  $/m);
  });

  it("単勝が無くても併記する", () => {
    const horses = horsesOf(8).map((horse) => ({ ...horse, extra: horse.extra?.includes("★") ? " ★注目穴" : "" }));
    const markdown = rankingMarkdown(horses);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toMatch(/#### 1位 1 テストホース1（騎手1・58\.0kg） 90点・複勝率 \d+%/);
    expect(annotated).not.toContain("単勝");
  });

  it("単勝が整数でも併記し、末尾はそのまま残す", () => {
    const horses = horsesOf(8);
    horses[0] = { ...horses[0]!, extra: " 単勝 3 👑特出" };
    const markdown = rankingMarkdown(horses);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toMatch(/90点・複勝率 \d+% 単勝 3 👑特出/);
  });

  it("単勝や印のあいだの空白が複数でも併記する", () => {
    const horses = horsesOf(8);
    horses[0] = { ...horses[0]!, extra: "  単勝  3.1  👑特出  ★注目穴" };
    const markdown = rankingMarkdown(horses);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toMatch(/90点・複勝率 \d+%  単勝  3\.1  👑特出  ★注目穴/);
  });

  it("読めない見出しがあれば本文をそのまま返す", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const markdown = rankingMarkdown(horsesOf(8)).replace("#### 2位 2 テストホース2（騎手2・58.0kg） 89点", "#### 2位 テストホース2 89点");
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
      raceKey: RACE_KEY,
    });
    expect(annotated).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("すでに複勝率がある見出しは変えない", () => {
    const markdown = rankingMarkdown(horsesOf(8)).replace("90点 単勝 3.1 👑特出", "90点・複勝率 33% 単勝 3.1 👑特出");
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toBe(markdown);
  });

  it("注記だけがすでにあっても本文を変えない", () => {
    const markdown = rankingMarkdown(horsesOf(8)).replace(
      "> **【指数サマリー】** 最高指数: テスト",
      `> **【指数サマリー】** 最高指数: テスト\n${PLACE_RATE_NOTE}`,
    );
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(annotated).toBe(markdown);
  });

  it("注記がすでにあれば二重に足さない", () => {
    const first = annotatePlaceRatesInMarkdown(rankingMarkdown(horsesOf(8)), {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    const second = annotatePlaceRatesInMarkdown(first, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
    });
    expect(second).toBe(first);
    expect(second.split(PLACE_RATE_NOTE)).toHaveLength(2);
  });

  it("取消・除外の馬は計算から外し、その見出しは変えない", () => {
    const markdown = rankingMarkdown(horsesOf(9));
    const field = fieldFromEntries(
      entriesTable([
        { horse_number: 1 },
        { horse_number: 2 },
        { horse_number: 3 },
        { horse_number: 4 },
        { horse_number: 5 },
        { horse_number: 6 },
        { horse_number: 7 },
        { horse_number: 8 },
        { horse_number: 9, race_abnormality: "出走取消" },
      ]),
      "2026-12-27",
      11,
    );
    expect(field.scratchesKnown).toBe(true);
    expect(field.starters.size).toBe(8);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field,
    });
    expect(annotated).toContain("#### 9位 9 テストホース9（騎手9・58.0kg） 82点 ★注目穴");
    expect(annotated).not.toMatch(/9位 9 .*複勝率/);
    expect(annotated).toMatch(/1位 1 .*90点・複勝率 \d+%/);
    const places = placeProbabilities([90, 89, 88, 87, 86, 85, 84, 83], DEFAULT_PLACE_RATE_BETA) ?? [];
    expect(sum(places)).toBeCloseTo(3, 10);
  });

  it("取消が分からなければ見出しの馬を対象にする", () => {
    const field = fieldFromEntries(
      entriesTable(
        horsesOf(8).map((horse) => ({ horse_number: horse.number })),
        { abnormalityColumn: false },
      ),
      "2026-12-27",
      11,
    );
    expect(field.scratchesKnown).toBe(false);
    const markdown = rankingMarkdown(horsesOf(8));
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field,
    });
    expect(annotated).toContain("複勝率");
  });

  it("指数サマリーが無ければ本文をそのまま返す", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const markdown = rankingMarkdown(horsesOf(8)).replace("> **【指数サマリー】** 最高指数: テスト\n", "");
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
      raceKey: RACE_KEY,
    });
    expect(annotated).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("同じ馬番が二度出たら本文をそのまま返す", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const horses = horsesOf(8);
    horses[1] = { ...horses[1]!, number: 1 };
    const markdown = rankingMarkdown(horses);
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field: UNKNOWN_FIELD,
      raceKey: RACE_KEY,
    });
    expect(annotated).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("発走除外の馬も計算から外す", () => {
    const markdown = rankingMarkdown(horsesOf(6));
    const field = fieldFromEntries(
      entriesTable([
        { horse_number: 1 },
        { horse_number: 2 },
        { horse_number: 3 },
        { horse_number: 4 },
        { horse_number: 5 },
        { horse_number: 6, race_abnormality: "発走除外" },
      ]),
      "2026-12-27",
      11,
    );
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field,
    });
    expect(annotated).toContain("#### 6位 6 テストホース6（騎手6・58.0kg） 85点 ★注目穴");
    expect(annotated).toMatch(/1位 1 .*90点・複勝率 \d+%/);
    const places = placeProbabilities([90, 89, 88, 87, 86], DEFAULT_PLACE_RATE_BETA) ?? [];
    expect(sum(places)).toBeCloseTo(2, 10);
  });

  it("出走頭数と見出しの頭数が合わなければ本文をそのまま返す", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const field = fieldFromEntries(
      entriesTable(horsesOf(8).map((horse) => ({ horse_number: horse.number }))),
      "2026-12-27",
      11,
    );
    const markdown = rankingMarkdown(horsesOf(7));
    const annotated = annotatePlaceRatesInMarkdown(markdown, {
      beta: DEFAULT_PLACE_RATE_BETA,
      field,
      raceKey: RACE_KEY,
    });
    expect(annotated).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("β の KV 読み込み", () => {
  it("キーが無ければ既定値", async () => {
    const env = memoryEnv();
    expect(await readPlaceRateBeta(env.PIPELINE_KV)).toBe(DEFAULT_PLACE_RATE_BETA);
  });

  it("正の数ならその値を使う", async () => {
    const env = memoryEnv();
    await env.PIPELINE_KV.put("place_rate_beta", "0.2");
    expect(await readPlaceRateBeta(env.PIPELINE_KV)).toBe(0.2);
  });

  it("数値でない、0 以下なら既定値にしてログへ残す", async () => {
    const env = memoryEnv();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    await env.PIPELINE_KV.put("place_rate_beta", "abc");
    expect(await readPlaceRateBeta(env.PIPELINE_KV)).toBe(DEFAULT_PLACE_RATE_BETA);
    await env.PIPELINE_KV.put("place_rate_beta", "0");
    expect(await readPlaceRateBeta(env.PIPELINE_KV)).toBe(DEFAULT_PLACE_RATE_BETA);
    await env.PIPELINE_KV.put("place_rate_beta", "-1");
    expect(await readPlaceRateBeta(env.PIPELINE_KV)).toBe(DEFAULT_PLACE_RATE_BETA);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});

describe("POST /predictions での併記", () => {
  const bodyBase = {
    race_key: RACE_KEY,
    race_name: "有馬記念",
    confidence: "B",
    upset: "中波乱",
    index_distribution: "標準",
    bets: [1, 2, 3],
    facts: { note: "fixture" },
    prompt_version: "1.0",
    model: "grok-fixture",
  };

  it("保存する本文へ複勝率を入れ、買い目は変えない", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, false);
    expect(entriesKey(RACE_KEY)).toBe(`entries:${RACE_KEY}`);
    await writeJson(
      env.PIPELINE_KV,
      entriesKey(RACE_KEY),
      entriesTable(horsesOf(8).map((horse) => ({ horse_number: horse.number }))),
    );
    const markdown = rankingMarkdown(horsesOf(8));
    const response = await handlePredictions(
      new Request("https://example.test/predictions", {
        method: "POST",
        body: JSON.stringify({ ...bodyBase, markdown }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const saved = JSON.parse((await env.PIPELINE_KV.get(`prediction:${RACE_KEY}`)) ?? "{}") as {
      markdown: string;
      bets: number[];
    };
    expect(saved.markdown).toContain("複勝率");
    expect(saved.markdown).toContain(PLACE_RATE_NOTE);
    expect(saved.bets).toEqual([1, 2, 3]);
  });

  it("見出しが読めなくても保存は成功し、本文はそのまま", async () => {
    const env = memoryEnv();
    await writeGrokEnabled(env.PIPELINE_KV, false);
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const markdown = rankingMarkdown(horsesOf(8)).replace(
      "#### 3位 3 テストホース3（騎手3・58.0kg） 88点",
      "#### 壊れた見出し",
    );
    const response = await handlePredictions(
      new Request("https://example.test/predictions", {
        method: "POST",
        body: JSON.stringify({ ...bodyBase, markdown }),
      }),
      env,
    );
    expect(response.status).toBe(200);
    const saved = JSON.parse((await env.PIPELINE_KV.get(`prediction:${RACE_KEY}`)) ?? "{}") as { markdown: string };
    expect(saved.markdown).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("出馬表が壊れていても見出しの馬で併記し、保存は止めない", async () => {
    const env = memoryEnv();
    await env.PIPELINE_KV.put(entriesKey(RACE_KEY), "{not-json");
    const markdown = rankingMarkdown(horsesOf(8));
    const annotated = await annotatePredictionMarkdown(env.PIPELINE_KV, RACE_KEY, markdown);
    expect(annotated).toContain("複勝率");
  });

  it("想定外の失敗でも元の本文を返す", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const kv = {
      get: async () => {
        throw new Error("kv down");
      },
    } as unknown as KVNamespace;
    const markdown = rankingMarkdown(horsesOf(8));
    expect(await annotatePredictionMarkdown(kv, RACE_KEY, markdown)).toBe(markdown);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("KV の β を使って併記する", async () => {
    const env = memoryEnv();
    await env.PIPELINE_KV.put("place_rate_beta", "0.05");
    const markdown = rankingMarkdown(horsesOf(8, [92, 70, 70, 70, 70, 70, 70, 70]));
    const annotated = await annotatePredictionMarkdown(env.PIPELINE_KV, RACE_KEY, markdown);
    const places = placeProbabilities([92, 70, 70, 70, 70, 70, 70, 70], 0.05) ?? [];
    expect(annotated).toContain(`92点・複勝率 ${formatPlaceRatePercent(places[0] ?? 0)}%`);
    const defaultPlaces = placeProbabilities([92, 70, 70, 70, 70, 70, 70, 70], DEFAULT_PLACE_RATE_BETA) ?? [];
    expect(formatPlaceRatePercent(places[0] ?? 0)).not.toBe(formatPlaceRatePercent(defaultPlaces[0] ?? 0));
  });
});
