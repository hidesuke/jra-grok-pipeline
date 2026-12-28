import { cellNumber, cellString, isBashiraTable, tableToObjects, type BashiraTable } from "./bashira.ts";
import { PLACE_RATE_BETA_KEY, entriesKey } from "./kvKeys.ts";
import { parseRaceKey } from "./raceKey.ts";

/** 勝率変換の β。KV に無いとき、または不正なときの暫定値。 */
export const DEFAULT_PLACE_RATE_BETA = 0.1321;

/** 指数サマリーの直後に入れる注記。二重処理の判定にも使う。 */
export const PLACE_RATE_NOTE = "> 複勝率は指数から計算した参考値です（Dify版で較正）。";

const RANKING_HEADING = "指数ランキングと短評";
const SUMMARY_PREFIX = "> **【指数サマリー】**";
const SCRATCH_ABNORMALITIES = new Set(["出走取消", "発走除外", "競走除外"]);

/**
 * 指数ランキングの馬見出し。
 * 順位、半角の馬番、馬名、全角括弧、点数まで読めればよい。
 * 単勝・印・行末の空白など、点数より後ろは見ない。書き換えでもそのまま残す。
 */
const HORSE_HEADING = /^####\s+(\d+)位\s+(\d+)\s+(.+?)（.+?）\s+(\d+)点/;

export interface RankedHorse {
  lineIndex: number;
  horseNumber: number;
  index: number;
  line: string;
}

export interface FieldInfo {
  /** 取消・除外を出走情報から判定できたか。 */
  scratchesKnown: boolean;
  scratched: Set<number>;
  /** 取消・除外を除いた出走馬番。判定できないときは空。 */
  starters: Set<number>;
}

function headingText(line: string): string | null {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  return match ? match[2].trim() : null;
}

function isDivider(line: string): boolean {
  return /^(-{3,}|\*{3,}|_{3,})$/.test(line.trim());
}

/** 勝率 p_i = exp(β×指数_i) / Σ exp(β×指数_j)。最大値を引いて桁あふれを避ける。 */
export function winProbabilities(indexes: number[], beta: number): number[] {
  const scaled = indexes.map((index) => beta * index);
  const max = Math.max(...scaled);
  const weights = scaled.map((value) => Math.exp(value - max));
  const total = weights.reduce((sum, value) => sum + value, 0);
  return weights.map((value) => value / total);
}

/**
 * 2着内確率。p_i + Σ_{j≠i} p_j・p_i/(1−p_j)。
 * 5〜7 頭では複勝が 2 着までなので、これを複勝率として使う。
 */
export function top2Probabilities(p: number[]): number[] {
  return p.map((pi, i) => {
    let total = pi;
    for (let j = 0; j < p.length; j++) {
      if (j === i) continue;
      const denom = 1 - p[j];
      if (!(denom > 0)) return Number.NaN;
      total += p[j] * (pi / denom);
    }
    return total;
  });
}

/**
 * 3着内確率（ハービル式）。
 * P_i = p_i + Σ_{j≠i} p_j・p_i/(1−p_j)
 *     + Σ_{j≠i} Σ_{k≠i,j} p_j・p_k/(1−p_j)・p_i/(1−p_j−p_k)
 */
export function top3Probabilities(p: number[]): number[] {
  return p.map((pi, i) => {
    let total = pi;
    for (let j = 0; j < p.length; j++) {
      if (j === i) continue;
      const denomJ = 1 - p[j];
      if (!(denomJ > 0)) return Number.NaN;
      total += p[j] * (pi / denomJ);
      for (let k = 0; k < p.length; k++) {
        if (k === i || k === j) continue;
        const denomJk = 1 - p[j] - p[k];
        if (!(denomJk > 0)) return Number.NaN;
        total += p[j] * (p[k] / denomJ) * (pi / denomJk);
      }
    }
    return total;
  });
}

/** 頭数に応じた複勝率。4 頭以下は null。5〜7 頭は 2 着内、8 頭以上は 3 着内。 */
export function placeProbabilities(indexes: number[], beta: number): number[] | null {
  if (indexes.length <= 4) return null;
  const wins = winProbabilities(indexes, beta);
  const places = indexes.length <= 7 ? top2Probabilities(wins) : top3Probabilities(wins);
  if (places.some((value) => !Number.isFinite(value))) return null;
  return places;
}

export function formatPlaceRatePercent(probability: number): number {
  return Math.round(probability * 100);
}

/** KV の β を読む。無い・不正なら既定値。不正なときは警告ログを残す。 */
export async function readPlaceRateBeta(kv: KVNamespace): Promise<number> {
  const raw = await kv.get(PLACE_RATE_BETA_KEY);
  if (raw == null || raw.trim() === "") return DEFAULT_PLACE_RATE_BETA;
  const value = Number(raw.trim());
  if (!Number.isFinite(value) || value <= 0) {
    console.warn(
      JSON.stringify({
        event: "place_rate_beta_invalid",
        key: PLACE_RATE_BETA_KEY,
        raw,
        fallback: DEFAULT_PLACE_RATE_BETA,
      }),
    );
    return DEFAULT_PLACE_RATE_BETA;
  }
  return value;
}

/**
 * 出走情報から取消・除外を拾う。
 * race_abnormality 列が無い、当該レースの行が無い、表として読めないときは判定できない。
 */
export function fieldFromEntries(entries: unknown, raceDate: string, raceNo: number): FieldInfo {
  const unknown: FieldInfo = { scratchesKnown: false, scratched: new Set(), starters: new Set() };
  if (!isBashiraTable(entries)) return unknown;
  const table = entries as BashiraTable;
  if (!table.columns.includes("race_abnormality") || !table.columns.includes("horse_number")) return unknown;

  const current = tableToObjects(table).filter(
    (row) => cellString(row, "race_meeting_date") === raceDate && cellNumber(row, "race_number") === raceNo,
  );
  if (current.length === 0) return unknown;

  const scratched = new Set<number>();
  const starters = new Set<number>();
  for (const row of current) {
    const horseNumber = cellNumber(row, "horse_number");
    if (horseNumber == null) return unknown;
    const abnormality = cellString(row, "race_abnormality");
    if (abnormality && SCRATCH_ABNORMALITIES.has(abnormality)) scratched.add(horseNumber);
    else starters.add(horseNumber);
  }
  return { scratchesKnown: true, scratched, starters };
}

function rankingSectionRange(lines: string[]): { start: number; end: number } | null {
  const start = lines.findIndex((line) => headingText(line) === RANKING_HEADING);
  if (start < 0) return null;
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (isDivider(line) || headingText(line) === "版のフッター") {
      end = i;
      break;
    }
    const heading = headingText(line);
    if (heading && /^##\s/.test(line)) {
      end = i;
      break;
    }
  }
  return { start, end };
}

function parseHorseHeading(line: string): { horseNumber: number; index: number } | null {
  const match = HORSE_HEADING.exec(line);
  if (!match) return null;
  return { horseNumber: Number(match[2]), index: Number(match[4]) };
}

function insertPlaceRate(line: string, index: number, percent: number): string | null {
  const needle = `${index}点`;
  const close = line.indexOf("）");
  const at = close >= 0 ? line.indexOf(needle, close) : -1;
  if (at < 0) return null;
  return `${line.slice(0, at + needle.length)}・複勝率 ${percent}%${line.slice(at + needle.length)}`;
}

function skip(reason: string, raceKey: string | undefined, markdown: string): string {
  console.warn(JSON.stringify({ event: "place_rate_skipped", race_key: raceKey ?? null, reason }));
  return markdown;
}

/**
 * 「## 指数ランキングと短評」の各馬見出しへ複勝率を併記する。
 * 読めない・頭数が合わないときは本文をそのまま返す。買い目には使わない。
 */
export function annotatePlaceRatesInMarkdown(
  markdown: string,
  options: { beta: number; field: FieldInfo; raceKey?: string },
): string {
  const newline = markdown.includes("\r\n") ? "\r\n" : "\n";
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const range = rankingSectionRange(lines);
  if (!range) return skip("ranking_section_missing", options.raceKey, markdown);

  const section = lines.slice(range.start + 1, range.end);
  if (section.some((line) => /^####\s/.test(line) && line.includes("複勝率"))) {
    return markdown;
  }
  if (section.some((line) => line.trim() === PLACE_RATE_NOTE)) {
    return markdown;
  }

  const horses: RankedHorse[] = [];
  for (let i = range.start + 1; i < range.end; i++) {
    const line = lines[i] ?? "";
    if (!/^####\s/.test(line)) continue;
    const parsed = parseHorseHeading(line);
    if (!parsed) return skip("unreadable_heading", options.raceKey, markdown);
    horses.push({ lineIndex: i, horseNumber: parsed.horseNumber, index: parsed.index, line });
  }
  if (horses.length === 0) return skip("no_horse_headings", options.raceKey, markdown);

  const numbers = horses.map((horse) => horse.horseNumber);
  if (new Set(numbers).size !== numbers.length) return skip("duplicate_horse_number", options.raceKey, markdown);

  const field = options.field;
  const ranked = field.scratchesKnown
    ? horses.filter((horse) => !field.scratched.has(horse.horseNumber))
    : horses;

  if (field.scratchesKnown) {
    const rankedNumbers = new Set(ranked.map((horse) => horse.horseNumber));
    if (rankedNumbers.size !== field.starters.size) {
      return skip("field_size_mismatch", options.raceKey, markdown);
    }
    for (const horseNumber of rankedNumbers) {
      if (!field.starters.has(horseNumber)) return skip("field_size_mismatch", options.raceKey, markdown);
    }
  }

  if (ranked.length <= 4) return markdown;

  const places = placeProbabilities(
    ranked.map((horse) => horse.index),
    options.beta,
  );
  if (!places) return skip("probability_failed", options.raceKey, markdown);

  const percentByNumber = new Map<number, number>();
  ranked.forEach((horse, i) => {
    percentByNumber.set(horse.horseNumber, formatPlaceRatePercent(places[i] ?? 0));
  });

  const next = [...lines];
  for (const horse of ranked) {
    const percent = percentByNumber.get(horse.horseNumber);
    if (percent == null) return skip("probability_failed", options.raceKey, markdown);
    const rewritten = insertPlaceRate(horse.line, horse.index, percent);
    if (!rewritten) return skip("unreadable_heading", options.raceKey, markdown);
    next[horse.lineIndex] = rewritten;
  }

  const summaryAt = next.findIndex(
    (line, i) => i > range.start && i < range.end && line.startsWith(SUMMARY_PREFIX),
  );
  if (summaryAt < 0) return skip("summary_missing", options.raceKey, markdown);
  next.splice(summaryAt + 1, 0, PLACE_RATE_NOTE);

  return next.join(newline);
}

/** 予想保存の直前に呼ぶ。失敗しても元の本文を返し、保存は止めない。 */
export async function annotatePredictionMarkdown(
  kv: KVNamespace,
  raceKey: string,
  markdown: string,
): Promise<string> {
  try {
    const beta = await readPlaceRateBeta(kv);
    const parsed = parseRaceKey(raceKey);
    let field: FieldInfo = { scratchesKnown: false, scratched: new Set(), starters: new Set() };
    if (parsed) {
      const raw = await kv.get(entriesKey(raceKey));
      if (raw) {
        try {
          field = fieldFromEntries(JSON.parse(raw) as unknown, parsed.date, parsed.raceNo);
        } catch {
          field = { scratchesKnown: false, scratched: new Set(), starters: new Set() };
        }
      }
    }
    return annotatePlaceRatesInMarkdown(markdown, { beta, field, raceKey });
  } catch (error) {
    console.warn(
      JSON.stringify({
        event: "place_rate_skipped",
        race_key: raceKey,
        reason: "unexpected_error",
        error: String(error),
      }),
    );
    return markdown;
  }
}
