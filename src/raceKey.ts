const VENUE_NAME_TO_CODE: Record<string, string> = {
  札幌: "01",
  函館: "02",
  福島: "03",
  新潟: "04",
  東京: "05",
  中山: "06",
  中京: "07",
  京都: "08",
  阪神: "09",
  小倉: "10",
};

const VENUE_CODE_TO_NAME: Record<string, string> = Object.fromEntries(
  Object.entries(VENUE_NAME_TO_CODE).map(([name, code]) => [code, name]),
);

export function venueCodeOf(track: string): string | null {
  const name = track.replace(/競馬場$/, "").trim();
  return VENUE_NAME_TO_CODE[name] ?? null;
}

export function venueNameOf(code: string): string {
  return VENUE_CODE_TO_NAME[code] ?? code;
}

/** BASHIRA の race_id と同じ `YYYYMMDD-場コード2桁-レース番号2桁`。 */
export function raceKeyOf(date: string, venueCode: string, raceNo: number): string {
  return `${date.replaceAll("-", "")}-${venueCode.padStart(2, "0")}-${String(raceNo).padStart(2, "0")}`;
}

export function parseRaceKey(raceKey: string): { date: string; venueCode: string; raceNo: number } | null {
  const match = /^(\d{4})(\d{2})(\d{2})-(\d{2})-(\d{2})$/.exec(raceKey);
  if (!match) return null;
  const date = `${match[1]}-${match[2]}-${match[3]}`;
  const raceNo = Number(match[5]);
  if (!Number.isInteger(raceNo) || raceNo < 1 || raceNo > 12) return null;
  return { date, venueCode: match[4], raceNo };
}
