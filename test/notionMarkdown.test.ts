import { describe, expect, it } from "vitest";
import { markdownToBlocks, predictionMarkdownProblem } from "../src/notionMarkdown.ts";
import { PLACE_RATE_NOTE } from "../src/placeRate.ts";

const markdown = `## レース情報
中山11R
## レース総合判定
本線
## 競馬新聞風印予想
◎1
## 買い目推奨・馬券戦術
1-2-3
## 予想の観点・注目ポイント
先行
## 関連コース
東京芝
## 展開予想
平均
## 指数ランキングと短評
1位
---
## 版のフッター
プロンプト 1.0
`;

describe("Markdown から Notion ブロック", () => {
  it("見出しと区切り線を heading と divider にする", () => {
    const blocks = markdownToBlocks(markdown);
    expect(blocks[0]).toMatchObject({ type: "heading_2" });
    expect(blocks.some((block) => block.type === "divider")).toBe(true);
    expect(blocks.at(-2)).toMatchObject({ type: "heading_2" });
  });

  it("見出しの順が違えば理由を返す", () => {
    expect(predictionMarkdownProblem(markdown)).toBeNull();
    expect(predictionMarkdownProblem("## レース情報\nだけ")).toContain("レース総合判定");
  });

  it("mermaid のフェンスを code ブロックにする", () => {
    const blocks = markdownToBlocks(
      ["```mermaid", "%%{init: {\"theme\": \"neutral\"} }%%", "xychart-beta horizontal", "```"].join("\n"),
    );
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "code",
      code: {
        language: "mermaid",
        rich_text: [{ type: "text", text: { content: "%%{init: {\"theme\": \"neutral\"} }%%\nxychart-beta horizontal" } }],
      },
    });
  });

  it("言語なしのフェンスは plain text にする", () => {
    const blocks = markdownToBlocks(["```", "メモ 1", "メモ 2", "```"].join("\n"));
    expect(blocks[0]).toMatchObject({
      type: "code",
      code: { language: "plain text", rich_text: [{ text: { content: "メモ 1\nメモ 2" } }] },
    });
  });

  it("未知の言語は plain text にし、~~~ も扱う", () => {
    const blocks = markdownToBlocks(["~~~csv", "a,b", "~~~"].join("\n"));
    expect(blocks[0]).toMatchObject({ type: "code", code: { language: "plain text" } });
  });

  it("h4 は heading_4、h5 は heading_4 に丸め、太字は残す", () => {
    const blocks = markdownToBlocks("#### 1位 2 テストホースA（先行）90点\n##### **注目** の短評");
    expect(blocks[0]).toMatchObject({
      type: "heading_4",
      heading_4: { rich_text: [{ text: { content: "1位 2 テストホースA（先行）90点" } }] },
    });
    expect(blocks[1]).toMatchObject({
      type: "heading_4",
      heading_4: { rich_text: [{ text: { content: "注目" }, annotations: { bold: true } }, { text: { content: " の短評" } }] },
    });
    expect(JSON.stringify(blocks)).not.toContain("####");
    expect(JSON.stringify(blocks)).not.toContain("#####");
  });

  it("コードの中の見出しとリストは解釈しない", () => {
    const blocks = markdownToBlocks(["```", "# 見出しではない", "- リストではない", "**太字ではない**", "```", "## レース情報"].join("\n"));
    expect(blocks[0]?.type).toBe("code");
    expect(blocks[0]).toMatchObject({
      code: { rich_text: [{ text: { content: "# 見出しではない\n- リストではない\n**太字ではない**" } }] },
    });
    expect(blocks[1]).toMatchObject({ type: "heading_2" });
  });

  it("コードが 2000 文字を超えたら text を分ける", () => {
    const body = `${"あ".repeat(2000)}い`;
    const blocks = markdownToBlocks(["```", body, "```"].join("\n"));
    const rich = (blocks[0] as unknown as { code: { rich_text: Array<{ text: { content: string } }> } }).code.rich_text;
    expect(rich).toHaveLength(2);
    expect(rich[0]?.text.content).toHaveLength(2000);
    expect(rich[1]?.text.content).toBe("い");
  });

  it("閉じフェンスが無ければ文末までをコードにする", () => {
    const blocks = markdownToBlocks("```mermaid\nxychart-beta\n  余白");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "code",
      code: { language: "mermaid", rich_text: [{ text: { content: "xychart-beta\n  余白" } }] },
    });
  });

  it("リストと表と太字はこれまでどおり変換する", () => {
    const blocks = markdownToBlocks(["- **先行**", "1. 差し", "| 馬 | 点 |", "| --- | --- |", "| A | 90 |"].join("\n"));
    expect(blocks[0]).toMatchObject({ type: "bulleted_list_item" });
    expect(blocks[1]).toMatchObject({ type: "numbered_list_item" });
    expect(blocks[2]).toMatchObject({ type: "table" });
    expect(JSON.stringify(blocks[0])).toContain("\"bold\":true");
  });

  it("太字付きの引用行を quote にし、> は残さない", () => {
    const blocks = markdownToBlocks("> **【指数サマリー】** 最高指数: 90点 / 指数分布: 標準");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "quote",
      quote: {
        rich_text: [
          { text: { content: "【指数サマリー】" }, annotations: { bold: true } },
          { text: { content: " 最高指数: 90点 / 指数分布: 標準" } },
        ],
      },
    });
    expect(JSON.stringify(blocks)).not.toContain("> ");
  });

  it("連続する引用行は改行でつないで 1 つの quote にする", () => {
    const blocks = markdownToBlocks(["> 一行目", "> **二行目**", "続きの段落"].join("\n"));
    expect(blocks).toHaveLength(2);
    expect(blocks[0]).toMatchObject({
      type: "quote",
      quote: {
        rich_text: [{ text: { content: "一行目\n" } }, { text: { content: "二行目" }, annotations: { bold: true } }],
      },
    });
    expect(blocks[1]).toMatchObject({
      type: "paragraph",
      paragraph: { rich_text: [{ text: { content: "続きの段落" } }] },
    });
  });

  it("コードブロックの中の > は quote にしない", () => {
    const blocks = markdownToBlocks(
      ["```", "> 引用ではない", "```", "```mermaid", "> xychart の注記", "```", "> 本物の引用"].join("\n"),
    );
    expect(blocks[0]).toMatchObject({
      type: "code",
      code: { language: "plain text", rich_text: [{ text: { content: "> 引用ではない" } }] },
    });
    expect(blocks[1]).toMatchObject({
      type: "code",
      code: { language: "mermaid", rich_text: [{ text: { content: "> xychart の注記" } }] },
    });
    expect(blocks[2]).toMatchObject({
      type: "quote",
      quote: { rich_text: [{ text: { content: "本物の引用" } }] },
    });
  });

  it("> の後ろに空白が無くても quote にする", () => {
    const blocks = markdownToBlocks(">空白なしの引用");
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toMatchObject({
      type: "quote",
      quote: { rich_text: [{ text: { content: "空白なしの引用" } }] },
    });
  });

  it("引用が 2000 文字を超えたら text を分ける", () => {
    const body = `${"あ".repeat(2000)}い`;
    const blocks = markdownToBlocks(`> ${body}`);
    const rich = (blocks[0] as unknown as { quote: { rich_text: Array<{ text: { content: string } }> } }).quote.rich_text;
    expect(blocks[0]?.type).toBe("quote");
    expect(rich).toHaveLength(2);
    expect(rich[0]?.text.content).toHaveLength(2000);
    expect(rich[1]?.text.content).toBe("い");
  });

  it("複勝率注記を含む予想本文のサマリーと注記を quote にする", () => {
    const prediction = [
      "## レース情報",
      "中山11R",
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
      "> **【指数サマリー】** 最高指数: 90点 / 指数分布: 標準",
      PLACE_RATE_NOTE,
      "```mermaid",
      "xychart-beta",
      "  title 指数",
      "```",
      "#### 1位 1 テストホースA（先行）90点・複勝率 33%",
      "---",
      "## 版のフッター",
      "プロンプト 1.0",
    ].join("\n");
    expect(predictionMarkdownProblem(prediction)).toBeNull();
    const blocks = markdownToBlocks(prediction);
    const quotes = blocks.filter((block) => block.type === "quote");
    expect(quotes).toHaveLength(1);
    expect(quotes[0]).toMatchObject({
      type: "quote",
      quote: {
        rich_text: [
          { text: { content: "【指数サマリー】" }, annotations: { bold: true } },
          { text: { content: " 最高指数: 90点 / 指数分布: 標準\n複勝率は指数から計算した参考値です（Dify版で較正）。" } },
        ],
      },
    });
    expect(blocks.some((block) => block.type === "code")).toBe(true);
    expect(blocks.some((block) => block.type === "heading_4")).toBe(true);
    expect(JSON.stringify(quotes)).not.toContain("> ");
  });
});
