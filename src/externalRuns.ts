/** Web 調査の海外成績。項目はどれも省略できる。壊れた要素は捨てる。 */

export interface ExternalPedigree {
  sire?: string;
  dam?: string;
  broodmare_sire?: string;
}

export interface ExternalCareer {
  starts: number | null;
  record: number[];
}

export interface ExternalRun {
  date?: string;
  country?: string;
  track?: string;
  race_name?: string;
  grade?: string;
  surface?: string;
  distance?: number;
  going?: string;
  runners?: number;
  finish?: number;
  margin?: string;
  jockey?: string;
  weight_kg?: number;
}

export interface ExternalHorse {
  horse_name: string;
  trainer_country?: string;
  pedigree?: ExternalPedigree;
  career?: ExternalCareer;
  runs: ExternalRun[];
  sources: string[];
  note?: string;
}

const RUN_LIMIT = 10;

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function dateKey(value: string | undefined): string {
  return (value ?? "").replaceAll("-", "");
}

function parsePedigree(value: unknown): ExternalPedigree | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  const pedigree: ExternalPedigree = {};
  const sire = text(row.sire);
  const dam = text(row.dam);
  const broodmareSire = text(row.broodmare_sire);
  if (sire) pedigree.sire = sire;
  if (dam) pedigree.dam = dam;
  if (broodmareSire) pedigree.broodmare_sire = broodmareSire;
  return pedigree.sire || pedigree.dam || pedigree.broodmare_sire ? pedigree : undefined;
}

function parseCareer(value: unknown): ExternalCareer | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const row = value as Record<string, unknown>;
  if (!Array.isArray(row.record) || row.record.length !== 4) return undefined;
  if (!row.record.every((item) => typeof item === "number" && Number.isInteger(item) && item >= 0)) return undefined;
  const starts = typeof row.starts === "number" && Number.isFinite(row.starts) ? row.starts : null;
  return { starts, record: row.record as number[] };
}

function parseRun(value: unknown): ExternalRun | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  const run: ExternalRun = {};
  const date = text(row.date);
  const country = text(row.country);
  const track = text(row.track);
  const raceName = text(row.race_name);
  const grade = text(row.grade);
  const surface = text(row.surface);
  const going = text(row.going);
  const margin = text(row.margin);
  const jockey = text(row.jockey);
  const distance = finiteNumber(row.distance);
  const runners = finiteNumber(row.runners);
  const finish = finiteNumber(row.finish);
  const weight = finiteNumber(row.weight_kg);
  if (date) run.date = date;
  if (country) run.country = country;
  if (track) run.track = track;
  if (raceName) run.race_name = raceName;
  if (grade) run.grade = grade;
  if (surface) run.surface = surface;
  if (going) run.going = going;
  if (margin) run.margin = margin;
  if (jockey) run.jockey = jockey;
  if (distance != null) run.distance = distance;
  if (runners != null) run.runners = runners;
  if (finish != null) run.finish = finish;
  if (weight != null) run.weight_kg = weight;
  return Object.keys(run).length > 0 ? run : null;
}

function parseSources(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.trim().length > 0).map((item) => item.trim());
}

/** 新しい順に並べ、最大 10 件にする。日付の無い走は後ろ。 */
export function sortExternalRuns(runs: ExternalRun[]): ExternalRun[] {
  return [...runs]
    .sort((a, b) => dateKey(b.date).localeCompare(dateKey(a.date)))
    .slice(0, RUN_LIMIT);
}

export function parseExternalRuns(value: unknown): ExternalHorse[] {
  if (!Array.isArray(value)) return [];
  const out: ExternalHorse[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const row = item as Record<string, unknown>;
    const horseName = text(row.horse_name);
    if (!horseName) continue;
    const runs = Array.isArray(row.runs) ? row.runs.map(parseRun).filter((run): run is ExternalRun => run != null) : [];
    const horse: ExternalHorse = {
      horse_name: horseName,
      runs: sortExternalRuns(runs),
      sources: parseSources(row.sources),
    };
    const trainerCountry = text(row.trainer_country);
    const pedigree = parsePedigree(row.pedigree);
    const career = parseCareer(row.career);
    const note = text(row.note);
    if (trainerCountry) horse.trainer_country = trainerCountry;
    if (pedigree) horse.pedigree = pedigree;
    if (career) horse.career = career;
    if (note) horse.note = note;
    out.push(horse);
  }
  return out;
}

export function sameRaceDate(left: string | null | undefined, right: string | undefined): boolean {
  const a = dateKey(left ?? undefined);
  const b = dateKey(right);
  return Boolean(a && b && a === b);
}

export function formatExternalCareer(career: ExternalCareer): string {
  const starts = career.starts == null ? "" : ` / 出走${career.starts}`;
  return `${career.record.join("-")}${starts}`;
}

export function formatExternalRun(run: ExternalRun): string {
  const parts = [
    run.date ?? "-",
    run.country ?? "-",
    run.track ?? "-",
    run.race_name ?? "-",
    `格${run.grade ?? "-"}`,
    `${run.surface ?? "-"}${run.distance ?? "-"}`,
    `馬場${run.going ?? "-"}`,
    `${run.runners ?? "-"}頭`,
    `着順${run.finish ?? "-"}`,
    `着差${run.margin ?? "-"}`,
    run.jockey ?? "-",
    `斤量${run.weight_kg ?? "-"}`,
  ];
  return `- ${parts.join(" / ")}`;
}
