import { describe, expect, it } from "vitest";
import { markdownToBlocks, predictionMarkdownProblem } from "../src/notionMarkdown.ts";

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
});
