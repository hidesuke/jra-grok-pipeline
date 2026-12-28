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

/** Notion API が code ブロックで受け付ける言語。これ以外は plain text にする。 */
const NOTION_CODE_LANGUAGES = new Set([
  "abap",
  "arduino",
  "bash",
  "basic",
  "c",
  "clojure",
  "coffeescript",
  "c++",
  "c#",
  "css",
  "dart",
  "diff",
  "docker",
  "elixir",
  "elm",
  "erlang",
  "flow",
  "fortran",
  "f#",
  "gherkin",
  "glsl",
  "go",
  "graphql",
  "groovy",
  "haskell",
  "html",
  "java",
  "javascript",
  "json",
  "julia",
  "kotlin",
  "latex",
  "less",
  "lisp",
  "livescript",
  "lua",
  "makefile",
  "markdown",
  "markup",
  "matlab",
  "mermaid",
  "nix",
  "objective-c",
  "ocaml",
  "pascal",
  "perl",
  "php",
  "plain text",
  "powershell",
  "prolog",
  "protobuf",
  "python",
  "r",
  "reason",
  "ruby",
  "rust",
  "sass",
  "scala",
  "scheme",
  "scss",
  "shell",
  "sql",
  "swift",
  "typescript",
  "vb.net",
  "verilog",
  "vhdl",
  "visual basic",
  "webassembly",
  "xml",
  "yaml",
  "java/c/c++/c#",
]);

const CODE_LANGUAGE_ALIASES: Record<string, string> = {
  js: "javascript",
  ts: "typescript",
  py: "python",
  rb: "ruby",
  sh: "shell",
  yml: "yaml",
  md: "markdown",
  text: "plain text",
  txt: "plain text",
  plaintext: "plain text",
};

function headingLevel(line: string): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const match = /^(#{1,6})\s+(.+?)\s*$/.exec(line);
  if (!match) return null;
  return { level: match[1].length as 1 | 2 | 3 | 4 | 5 | 6, text: match[2].trim() };
}

function headingType(level: 1 | 2 | 3 | 4 | 5 | 6): "heading_1" | "heading_2" | "heading_3" | "heading_4" {
  if (level === 1) return "heading_1";
  if (level === 2) return "heading_2";
  if (level === 3) return "heading_3";
  return "heading_4";
}

function fenceOpen(line: string): { marker: string; language: string } | null {
  const match = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
  if (!match) return null;
  const marker = match[1] ?? "";
  const info = (match[2] ?? "").trim();
  if (marker.startsWith("`") && info.includes("`")) return null;
  return { marker, language: info.split(/\s+/)[0] ?? "" };
}

function isFenceClose(line: string, marker: string): boolean {
  const match = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line);
  if (!match) return false;
  const close = match[1] ?? "";
  return close[0] === marker[0] && close.length >= marker.length;
}

function notionCodeLanguage(language: string): string {
  const raw = language.trim().toLowerCase();
  if (!raw) return "plain text";
  if (NOTION_CODE_LANGUAGES.has(raw)) return raw;
  return CODE_LANGUAGE_ALIASES[raw] ?? "plain text";
}

/** コード本文は空白と改行を残し、2000 文字ごとに分ける。空なら空の配列。 */
function codeRichText(content: string): RichText[] {
  if (content.length === 0) return [];
  const chunks: RichText[] = [];
  for (let i = 0; i < content.length; i += TEXT_LIMIT) {
    chunks.push({ type: "text", text: { content: content.slice(i, i + TEXT_LIMIT) } });
  }
  return chunks;
}

/**
 * 行頭の `>` を引用行として読む。
 * `> ` の後ろ、または `>` の直後から本文を取る。引用行でなければ null。
 */
function quoteText(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith(">")) return null;
  const rest = trimmed.slice(1);
  return rest.startsWith(" ") ? rest.slice(1) : rest;
}

function isBlockStart(line: string): boolean {
  return Boolean(
    headingLevel(line) ||
      isDivider(line) ||
      tableCells(line) ||
      fenceOpen(line) ||
      quoteText(line) !== null ||
      /^\s*[-*]\s+/.test(line) ||
      /^\s*\d+\.\s+/.test(line),
  );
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
 * 見出し、区切り線、箇条書き、番号付き、表、コード、引用、段落を扱う。
 * #### は heading_4。##### 以上は heading_4 に丸める。
 * 行頭の `>` は quote。連続する引用行は、段落と同じく改行でつないで 1 ブロックにする。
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
    const fence = fenceOpen(line);
    if (fence) {
      index += 1;
      const body: string[] = [];
      while (index < lines.length && !isFenceClose(lines[index] ?? "", fence.marker)) {
        body.push(lines[index] ?? "");
        index += 1;
      }
      if (index < lines.length) index += 1;
      blocks.push(
        block("code", {
          rich_text: codeRichText(body.join("\n")),
          language: notionCodeLanguage(fence.language),
        }),
      );
      continue;
    }
    const heading = headingLevel(line);
    if (heading) {
      blocks.push(block(headingType(heading.level), { rich_text: inlineRichText(heading.text) }));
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
    const quoted = quoteText(line);
    if (quoted !== null) {
      const quote: string[] = [quoted];
      index += 1;
      while (index < lines.length) {
        const next = quoteText(lines[index] ?? "");
        if (next === null) break;
        quote.push(next);
        index += 1;
      }
      blocks.push(block("quote", { rich_text: inlineRichText(quote.join("\n")) }));
      continue;
    }
    const paragraph: string[] = [line.trim()];
    index += 1;
    while (index < lines.length) {
      const next = lines[index] ?? "";
      if (!next.trim() || isBlockStart(next)) {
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
