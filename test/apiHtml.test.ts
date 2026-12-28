import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const repoRoot = new URL("..", import.meta.url).pathname;
const htmlPath = new URL("../docs/api.html", import.meta.url).pathname;
const generatorPath = new URL("../scripts/build-api-html.mjs", import.meta.url).pathname;

function generateHtml(): string {
  return execFileSync(process.execPath, [generatorPath, "--stdout"], {
    cwd: repoRoot,
    encoding: "utf8",
  });
}

describe("静的 API HTML", () => {
  it("docs/api.html が現在の docs/openapi.yaml からの生成結果と一致する", () => {
    const committed = readFileSync(htmlPath, "utf8");
    const generated = generateHtml();
    if (committed !== generated) {
      expect.fail("docs/api.html が古いです。npm run build:api-html を実行してください");
    }
  });

  it("docs/api.html に script を含まない", () => {
    const committed = readFileSync(htmlPath, "utf8");
    expect(committed.toLowerCase()).not.toContain("<script");
  });
});
