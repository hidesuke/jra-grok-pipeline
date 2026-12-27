/** Notion の 1 ブロック。作成時に渡す最小の形。 */
export interface NotionBlock {
  object: "block";
  type: string;
  [key: string]: unknown;
}

interface RichText {
  type: "text";
  text: { content: string };
  annotations?: { bold?: boolean };
}

const TEXT_LIMIT = 2000;

/** 一次予想本文で守る見出し。この順で、Notion の heading にする。 */
export const PREDICTION_HEADINGS = [
  "レース情報",
  "レース総合判定",
  "競馬新聞風印予想",
  "買い目推奨・馬券戦術",
  "予想の観点・注目ポイント",
  "関連コース",
  "展開予想",
  "指数ランキングと短評",
] as const;

export const PREDICTION_FOOTER_HEADING = "版のフッター";

function richText(content: string, bold = false): RichText[] {
  const chunks: RichText[] = [];
  const text = content.length === 0 ? " " : content;
  for (let i = 0; i < text.length; i += TEXT_LIMIT) {
    const piece = text.slice(i, i + TEXT_LIMIT);
    chunks.push(bold ? { type: "text", text: { content: piece }, annotations: { bold: true } } : { type: "text", text: { content: piece } });
  }
  return chunks;
}

/** `**太字**` だけを注釈にする。ほかの記法は文字のまま残す。 */
export function inlineRichText(line: string): RichText[] {
  const parts = line.split(/(\*\*[^*]+\*\*)/g).filter((part) => part.length > 0);
  if (parts.length === 0) return richText("");
  const out: RichText[] = [];
  for (const part of parts) {
    const bold = part.startsWith("**") && part.endsWith("**") && part.length >= 4;
    const content = bold ? part.slice(2, -2) : part;
    out.push(...richText(content, bold));
  }
  return out;
}

function block(type: string, payload: Record<string, unknown>): NotionBlock {
  return { object: "block", type, [type]: payload };
}

function headingLevel(line: string): { level: 1 | 2 | 3; text: string } | null {
  const match = /^(#{1,3})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length as 1 | 2 | 3, text: match[2].trim() };
}

function isDivider(line: string): boolean {
  return /^(-{3,}|\*{3,}|_{3,})$/.test(line.trim());
}

function tableCells(line: string): string[] | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return null;
  return trimmed
    .slice(1, -1)
    .split("|")
    .map((cell) => cell.trim());
}

function isTableSeparator(cells: string[]): boolean {
  return cells.every((cell) => /^:?-{3,}:?$/.test(cell));
}

/**
 * Markdown を Notion のブロックへ変換する。
 * 見出し、区切り線、箇条書き、番号付き、表、段落を扱う。
 */
export function markdownToBlocks(markdown: string): NotionBlock[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const blocks: NotionBlock[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index] ?? "";
    if (!line.trim()) {
      index += 1;
      continue;
    }
    const heading = headingLevel(line);
    if (heading) {
      const type = heading.level === 1 ? "heading_1" : heading.level === 2 ? "heading_2" : "heading_3";
      blocks.push(block(type, { rich_text: inlineRichText(heading.text) }));
      index += 1;
      continue;
    }
    if (isDivider(line)) {
      blocks.push(block("divider", {}));
      index += 1;
      continue;
    }
    const cells = tableCells(line);
    if (cells) {
      const rows: string[][] = [];
      while (index < lines.length) {
        const row = tableCells(lines[index] ?? "");
        if (!row) break;
        if (!isTableSeparator(row)) rows.push(row);
        index += 1;
      }
      if (rows.length > 0) {
        const width = Math.max(...rows.map((row) => row.length));
        blocks.push(
          block("table", {
            table_width: width,
            has_column_header: true,
            has_row_header: false,
            children: rows.map((row) =>
              block("table_row", {
                cells: Array.from({ length: width }, (_, cellIndex) => inlineRichText(row[cellIndex] ?? "")),
              }),
            ),
          }),
        );
      }
      continue;
    }
    const bullet = /^\s*[-*]\s+(.+)$/.exec(line);
    if (bullet) {
      blocks.push(block("bulleted_list_item", { rich_text: inlineRichText(bullet[1]) }));
      index += 1;
      continue;
    }
    const numbered = /^\s*\d+\.\s+(.+)$/.exec(line);
    if (numbered) {
      blocks.push(block("numbered_list_item", { rich_text: inlineRichText(numbered[1]) }));
      index += 1;
      continue;
    }
    const paragraph: string[] = [line.trim()];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (!next.trim() || headingLevel(next) || isDivider(next) || tableCells(next) || /^\s*[-*]\s+/.test(next) || /^\s*\d+\.\s+/.test(next)) {
        break;
      }
      paragraph.push(next.trim());
      index += 1;
    }
    blocks.push(block("paragraph", { rich_text: inlineRichText(paragraph.join("\n")) }));
  }
  return blocks;
}

function headingTexts(markdown: string): string[] {
  return markdown
    .replace(/\r\n/g, "\n")
    .split("\n")
    .map((line) => headingLevel(line)?.text ?? "")
    .filter(Boolean);
}

/**
 * 一次予想本文の見出し順を確かめる。
 * 8 つの見出しのあと、区切り線、そのあと「版のフッター」。
 */
export function predictionMarkdownProblem(markdown: string): string | null {
  const headings = headingTexts(markdown);
  let cursor = 0;
  for (const required of PREDICTION_HEADINGS) {
    const found = headings.indexOf(required, cursor);
    if (found < 0) return `見出し「${required}」がこの順にありません`;
    cursor = found + 1;
  }
  const footerAt = headings.indexOf(PREDICTION_FOOTER_HEADING, cursor);
  if (footerAt < 0) return "見出し「版のフッター」がありません";
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const rankLine = lines.findIndex((line) => headingLevel(line)?.text === "指数ランキングと短評");
  const footerLine = lines.findIndex((line) => headingLevel(line)?.text === PREDICTION_FOOTER_HEADING);
  if (rankLine < 0 || footerLine < 0 || footerLine < rankLine) return "版のフッターの位置が違います";
  const between = lines.slice(rankLine + 1, footerLine);
  if (!between.some((line) => isDivider(line))) return "指数ランキングと短評のあと、版のフッターの前に区切り線がありません";
  return null;
}
