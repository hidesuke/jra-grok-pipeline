/**
 * Notion への書き込み。
 * 一次予想ページと一次予想ファクト DB のプロパティ仕様は、あとから渡される。
 * 今は差し替えられるインターフェースと TODO だけを置く。
 */

export interface PredictionWriteInput {
  raceKey: string;
  markdown: string;
  bets: number[];
  promptVersion: string;
  model: string;
}

export interface FactWriteInput {
  raceKey: string;
  date: string;
  venue: string;
  raceNo: number;
  raceCardMarkdown: string;
  facts: unknown;
  promptVersion: string;
  model: string;
  fetchedAt: string;
}

export interface NotionWriter {
  writePrediction(input: PredictionWriteInput): Promise<void>;
  writeFacts(input: FactWriteInput): Promise<void>;
}

/** 仕様が来るまでの仮置き。KV には保存済みなので、ここでは何もしない。 */
export class TodoNotionWriter implements NotionWriter {
  async writePrediction(input: PredictionWriteInput): Promise<void> {
    // TODO: 一次予想ページへ本文とプロパティを書く。プロパティ仕様は未受領。
    console.log(JSON.stringify({ event: "notion_prediction_todo", race_key: input.raceKey }));
  }

  async writeFacts(input: FactWriteInput): Promise<void> {
    // TODO: 一次予想ファクト DB へ 1 レース 1 行で書く。列の仕様は未受領。
    console.log(JSON.stringify({ event: "notion_facts_todo", race_key: input.raceKey }));
  }
}
