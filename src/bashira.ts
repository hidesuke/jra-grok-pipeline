/** BASHIRA の columns / rows 形式。Grok Bot がそのまま送る。 */
export interface BashiraTable {
  columns: string[];
  rows: unknown[][];
  row_count?: number;
  truncated?: boolean;
}

export type RowObject = Record<string, unknown>;

export function tableToObjects(table: BashiraTable): RowObject[] {
  return table.rows.map((row) => {
    const obj: RowObject = {};
    table.columns.forEach((column, index) => {
      obj[column] = row[index] ?? null;
    });
    return obj;
  });
}

export function isBashiraTable(value: unknown): value is BashiraTable {
  if (!value || typeof value !== "object") return false;
  const table = value as BashiraTable;
  return Array.isArray(table.columns) && Array.isArray(table.rows);
}

export function cellString(row: RowObject, key: string): string | null {
  const value = row[key];
  return typeof value === "string" && value.trim() ? value : null;
}

export function cellNumber(row: RowObject, key: string): number | null {
  const value = row[key];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}
