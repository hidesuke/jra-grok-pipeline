import { cellNumber, cellString, tableToObjects, type BashiraTable, type RowObject } from "./bashira.ts";
import { formatCareerCount, formatCourseCount, type CareerCount, type CourseCount } from "./courseStats.ts";
import {
  formatExternalCareer,
  formatExternalRun,
  sameRaceDate,
  type ExternalHorse,
} from "./externalRuns.ts";

export interface BabaForCard {
  summary: string;
  measuredAt: string;
}

export interface CourseFeatureForCard {
  key: string;
  text: string;
  promptVersion: string;
}

export interface JockeyTrainerStatsDoc {
  jockeys?: Record<string, { name?: string; starts?: number; top3?: number; place_rate?: number }>;
  trainers?: Record<string, { name?: string; starts?: number; top3?: number; place_rate?: number }>;
  updated_at?: string;
  data_through?: string;
}

function pedigreeCell(bashira: string | null, web: string | undefined): string {
  if (bashira) return bashira;
  if (web) return `${web}（Web調査）`;
  return "-";
}

function dash(value: unknown): string {
  if (value == null || value === "") return "-";
  return String(value);
}

function cornerText(row: RowObject): string {
  const corners = [
    cellNumber(row, "first_corner_position"),
    cellNumber(row, "second_corner_position"),
    cellNumber(row, "third_corner_position"),
    cellNumber(row, "fourth_corner_position"),
  ];
  if (corners.every((item) => item == null)) return "-";
  return corners.map((item) => (item == null ? "-" : String(item))).join("-");
}

function pastRunLine(row: RowObject): string {
  const parts = [
    dash(cellString(row, "race_meeting_date")),
    dash(cellString(row, "race_track")),
    dash(cellString(row, "race_name_main") ?? cellString(row, "race_condition")),
    `格${dash(cellString(row, "grade"))}`,
    `クラス${dash(cellString(row, "race_condition"))}`,
    `${dash(cellString(row, "surface"))}${dash(cellNumber(row, "distance"))}`,
    `馬場${dash(cellString(row, "track_condition"))}`,
    `天気${dash(cellString(row, "weather"))}`,
    `${dash(cellNumber(row, "scheduled_horse_count"))}頭`,
    `${dash(cellNumber(row, "horse_number"))}番`,
    `人気${dash(cellNumber(row, "win_odds_rank"))}`,
    `単勝${dash(cellNumber(row, "win_odds"))}`,
    dash(cellString(row, "jockey_name")),
    `斤量${dash(cellNumber(row, "weight_to_carry_kg"))}`,
    `馬体重${dash(cellNumber(row, "horse_weight"))}(${dash(cellNumber(row, "horse_weight_difference_with_previous_race"))})`,
    `着順${dash(cellNumber(row, "official_result"))}`,
    `時計${dash(cellNumber(row, "finish_time_sec"))}`,
    `着差${dash(cellNumber(row, "time_difference_with_winner_sec"))}`,
    `通過${cornerText(row)}`,
    `上がり${dash(cellNumber(row, "last_3f_sec"))}(${dash(cellNumber(row, "last_3f_rank"))})`,
    `間隔${dash(cellNumber(row, "days_since_last_race"))}日`,
    `ブリンカー${row.blinker === true ? "あり" : row.blinker === false ? "なし" : "-"}`,
  ];
  return `- ${parts.join(" / ")}`;
}

function statsLine(
  label: string,
  name: string | null,
  table: Record<string, { name?: string; starts?: number; top3?: number; place_rate?: number }> | undefined,
): string {
  if (!name) return `${label}: -`;
  const entry = table?.[name] ?? Object.values(table ?? {}).find((item) => item.name === name);
  if (!entry) return `${label}: ${name} / 成績なし`;
  const rate = typeof entry.place_rate === "number" ? entry.place_rate.toFixed(3) : "-";
  return `${label}: ${name} / 出走${dash(entry.starts)} 3着内${dash(entry.top3)} 複勝率${rate}`;
}

export interface RaceCardInput {
  raceKey: string;
  race: RowObject;
  entries: BashiraTable;
  courseStats: CourseCount[];
  careerStats?: CareerCount[];
  externalRuns?: ExternalHorse[];
  jockeyTrainer: JockeyTrainerStatsDoc | null;
  baba: BabaForCard | null;
  courseFeature: CourseFeatureForCard | null;
}

export interface RaceCard {
  race_key: string;
  markdown: string;
  course_cache_hit: boolean;
  course_cache_key: string | null;
}

/** 1 レース分の馬柱。人気とオッズは前日なので「-」。 */
export function buildRaceCard(input: RaceCardInput): RaceCard {
  const rows = tableToObjects(input.entries);
  const raceDate = cellString(input.race, "race_meeting_date") ?? "";
  const track = cellString(input.race, "race_track") ?? "";
  const raceNo = cellNumber(input.race, "race_number");
  const current = rows.filter((row) => cellString(row, "race_meeting_date") === raceDate && cellNumber(row, "race_number") === raceNo);
  const byHorse = new Map<string, RowObject[]>();
  for (const row of rows) {
    const name = cellString(row, "horse_name");
    if (!name) continue;
    const list = byHorse.get(name) ?? [];
    list.push(row);
    byHorse.set(name, list);
  }

  const lines: string[] = [];
  lines.push(`# ${raceDate} ${track}${raceNo ?? ""}R ${dash(cellString(input.race, "race_name_main"))}`);
  lines.push("");
  lines.push("## レース条件");
  lines.push(`- race_key: ${input.raceKey}`);
  lines.push(`- 格: ${dash(cellString(input.race, "grade"))}`);
  lines.push(`- 条件: ${dash(cellString(input.race, "race_condition"))} / ${dash(cellString(input.race, "race_type"))}`);
  lines.push(`- 斤量種別: ${dash(cellString(input.race, "weight_type"))}`);
  lines.push(`- コース: ${dash(cellString(input.race, "surface"))}${dash(cellNumber(input.race, "distance"))}m`);
  lines.push(`- 回り: ${dash(cellString(input.race, "turn_direction"))} / 内外: ${dash(cellString(input.race, "course_side"))}`);
  lines.push(`- 発走: ${dash(cellString(input.race, "post_time"))}`);
  lines.push(`- 頭数: ${dash(cellNumber(input.race, "number_of_runners") ?? cellNumber(input.race, "starters"))}`);
  lines.push(`- 天気: ${dash(cellString(input.race, "weather"))} / 馬場状態: ${dash(cellString(input.race, "track_condition"))}`);
  lines.push("");
  lines.push("## 馬場");
  if (input.baba) {
    lines.push(`- 計測時刻: ${input.baba.measuredAt}`);
    lines.push(`- ${input.baba.summary}`);
  } else {
    lines.push("- 馬場: 取得できず");
  }
  lines.push("");
  lines.push("## コースの特徴");
  if (input.courseFeature) {
    lines.push(`- キャッシュ: あり（${input.courseFeature.key}）`);
    lines.push("");
    lines.push(input.courseFeature.text);
  } else {
    lines.push("- キャッシュ: なし。予想の前にコースの特徴を調べ、PUT /course-features で保存すること。");
  }
  lines.push("");
  lines.push("## 出馬表");
  lines.push("| 枠 | 馬番 | 馬名 | 性齢 | 騎手 | 斤量 | 斤量種別 | 調教師 | 父 | 母 | 母父 | 通算 | 人気 | オッズ |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const starters = [...current].sort((a, b) => (cellNumber(a, "horse_number") ?? 99) - (cellNumber(b, "horse_number") ?? 99));
  const externalByHorse = new Map((input.externalRuns ?? []).map((item) => [item.horse_name, item]));
  for (const horse of starters) {
    const sexAge = `${dash(cellString(horse, "horse_sex"))}${dash(cellNumber(horse, "horse_age"))}`;
    const career = (input.careerStats ?? []).find((item) => item.horse_name === cellString(horse, "horse_name"));
    const careerText = career ? formatCareerCount(career) : dash(cellNumber(horse, "career_starts"));
    const external = externalByHorse.get(cellString(horse, "horse_name") ?? "");
    lines.push(
      `| ${dash(cellNumber(horse, "bracket_number"))} | ${dash(cellNumber(horse, "horse_number"))} | ${dash(cellString(horse, "horse_name"))} | ${sexAge} | ${dash(cellString(horse, "jockey_name"))} | ${dash(cellNumber(horse, "weight_to_carry_kg"))} | ${dash(cellString(horse, "weight_type") ?? cellString(input.race, "weight_type"))} | ${dash(cellString(horse, "trainer_name"))} | ${pedigreeCell(cellString(horse, "sire_name"), external?.pedigree?.sire)} | ${pedigreeCell(cellString(horse, "dam_name"), external?.pedigree?.dam)} | ${pedigreeCell(cellString(horse, "broodmare_sire_name"), external?.pedigree?.broodmare_sire)} | ${careerText} | - | - |`,
    );
  }
  lines.push("");
  lines.push("## 騎手・調教師成績");
  if (input.jockeyTrainer?.updated_at) {
    lines.push(`- 更新: ${input.jockeyTrainer.updated_at} / データ末日: ${dash(input.jockeyTrainer.data_through)}`);
  }
  for (const horse of starters) {
    lines.push(`- ${dash(cellNumber(horse, "horse_number"))} ${dash(cellString(horse, "horse_name"))}`);
    lines.push(`  - ${statsLine("騎手", cellString(horse, "jockey_name"), input.jockeyTrainer?.jockeys)}`);
    lines.push(`  - ${statsLine("調教師", cellString(horse, "trainer_name"), input.jockeyTrainer?.trainers)}`);
  }
  lines.push("");
  lines.push("## コース成績");
  lines.push("一次予想の本文には載せない。予想の判断に使う。");
  for (const horse of starters) {
    const name = cellString(horse, "horse_name") ?? "";
    const stats = input.courseStats.find((item) => item.horse_name === name);
    lines.push(`- ${dash(cellNumber(horse, "horse_number"))} ${name}`);
    if (!stats || (!stats.same_course && !stats.related_course && !stats.same_venue)) {
      lines.push("  - コース成績なし");
      continue;
    }
    lines.push(`  - ${formatCourseCount("当該コース", stats.same_course)}`);
    lines.push(`  - ${formatCourseCount("関連コース", stats.related_course)}`);
    lines.push(`  - ${formatCourseCount("当該競馬場", stats.same_venue)}`);
  }
  lines.push("");
  lines.push("## 過去走（最大10走）");
  for (const horse of starters) {
    const name = cellString(horse, "horse_name") ?? "";
    const past = (byHorse.get(name) ?? [])
      .filter((row) => !(cellString(row, "race_meeting_date") === raceDate && cellNumber(row, "race_number") === raceNo))
      .slice(0, 10);
    lines.push(`### ${dash(cellNumber(horse, "horse_number"))} ${name}`);
    if (past.length === 0) lines.push("- 過去走なし");
    else for (const run of past) lines.push(pastRunLine(run));
    const external = externalByHorse.get(name);
    if (external) {
      if (external.career) lines.push(`- 海外含む通算（Web調査）: ${formatExternalCareer(external.career)}`);
      const bashiraDates = past.map((row) => cellString(row, "race_meeting_date"));
      const overseas = external.runs.filter((run) => !bashiraDates.some((date) => sameRaceDate(date, run.date)));
      if (overseas.length > 0 || external.sources.length > 0 || external.note || external.trainer_country) {
        lines.push("- 海外成績（Web調査）");
        if (external.trainer_country) lines.push(`  - 厩舎の国: ${external.trainer_country}`);
        if (overseas.length === 0) lines.push("  - 海外の走なし");
        else for (const run of overseas) lines.push(`  ${formatExternalRun(run)}`);
        if (external.note) lines.push(`  - 補足: ${external.note}`);
        for (const source of external.sources) lines.push(`  - 出典: ${source}`);
      }
    }
    lines.push("");
  }

  return {
    race_key: input.raceKey,
    markdown: lines.join("\n").trim() + "\n",
    course_cache_hit: Boolean(input.courseFeature),
    course_cache_key: input.courseFeature?.key ?? null,
  };
}

/** ファクト本文。馬柱にコース成績が入っているので、それをそのまま使う。 */
export function buildFactMarkdown(cardMarkdown: string, courseStats: CourseCount[], entries: BashiraTable, race: RowObject): string {
  void courseStats;
  void entries;
  void race;
  return cardMarkdown.trim() + "\n";
}
