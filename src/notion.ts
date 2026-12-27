/**
 * Notion への書き込み。
 * DB の ID とトークンは secret から読む。コードにも設定ファイルにも書かない。
 */

import type { Env } from "./env.ts";
import { markdownToBlocks, type NotionBlock } from "./notionMarkdown.ts";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
const CHILDREN_LIMIT = 100;

export interface PredictionWriteInput {
  raceKey: string;
  raceName: string;
  date: string;
  venue: string;
  raceNo: number;
  markdown: string;
  confidence: string;
  upset: string;
  indexDistribution: string;
  pageUrl: string | null;
  factPageId: string;
}

export interface FactWriteInput {
  raceKey: string;
  date: string;
  venue: string;
  raceNo: number;
  markdown: string;
  source: string;
  promptVersion: string;
  model: string;
  fetchedAt: string;
}

export interface NotionWriter {
  writeFacts(input: FactWriteInput): Promise<string>;
  writePrediction(input: PredictionWriteInput): Promise<string>;
  linkFactToPrediction(factPageId: string, predictionPageId: string): Promise<void>;
}

export function notionConfigured(env: Env): boolean {
  return Boolean(env.NOTION_TOKEN?.trim() && env.NOTION_PREDICTION_DB_ID?.trim() && env.NOTION_FACT_DB_ID?.trim());
}

/** var のひな形から URL を組み立てる。ひな形が無ければ空。ホスト名はコードに書かない。 */
export function predictionPageUrl(env: Env, raceKey: string, date: string): string | null {
  const template = env.PREDICTION_URL_TEMPLATE?.trim() ?? "";
  if (!template) return null;
  return template.replaceAll("{race_key}", raceKey).replaceAll("{date}", date);
}

function titleProp(content: string) {
  return { title: [{ type: "text", text: { content: content.slice(0, 2000) } }] };
}

function textProp(content: string) {
  return { rich_text: [{ type: "text", text: { content: content.slice(0, 2000) } }] };
}

function selectProp(name: string) {
  return { select: { name } };
}

function dateProp(start: string) {
  return { date: { start } };
}

async function notionFetch(
  env: Env,
  path: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
): Promise<Record<string, unknown>> {
  const token = env.NOTION_TOKEN?.trim() ?? "";
  const response = await fetchImpl(`${NOTION_API}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${token}`,
      "Notion-Version": NOTION_VERSION,
      "Content-Type": "application/json",
    },
  });
  const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const message = typeof body.message === "string" ? body.message : `HTTP ${response.status}`;
    throw new Error(`notion_failed:${message}`);
  }
  return body;
}

async function appendChildren(env: Env, pageId: string, blocks: NotionBlock[], fetchImpl: typeof fetch): Promise<void> {
  for (let i = 0; i < blocks.length; i += CHILDREN_LIMIT) {
    await notionFetch(
      env,
      `/blocks/${pageId}/children`,
      { method: "PATCH", body: JSON.stringify({ children: blocks.slice(i, i + CHILDREN_LIMIT) }) },
      fetchImpl,
    );
  }
}

async function findFactPageId(env: Env, raceKey: string, fetchImpl: typeof fetch): Promise<string | null> {
  const databaseId = env.NOTION_FACT_DB_ID?.trim() ?? "";
  const body = await notionFetch(
    env,
    `/databases/${databaseId}/query`,
    {
      method: "POST",
      body: JSON.stringify({
        filter: { property: "race_key", rich_text: { equals: raceKey } },
        page_size: 1,
      }),
    },
    fetchImpl,
  );
  const results = Array.isArray(body.results) ? body.results : [];
  const first = results[0] as { id?: string } | undefined;
  return first?.id ?? null;
}

export class NotionApiWriter implements NotionWriter {
  constructor(
    private readonly env: Env,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async writeFacts(input: FactWriteInput): Promise<string> {
    const existing = await findFactPageId(this.env, input.raceKey, this.fetchImpl);
    if (existing) return existing;
    const blocks = markdownToBlocks(input.markdown);
    const created = await notionFetch(
      this.env,
      "/pages",
      {
        method: "POST",
        body: JSON.stringify({
          parent: { database_id: this.env.NOTION_FACT_DB_ID?.trim() },
          properties: {
            タイトル: titleProp(`${input.date} ${input.venue}${input.raceNo}R`),
            race_key: textProp(input.raceKey),
            開催日: dateProp(input.date),
            競馬場: selectProp(input.venue),
            レース番号: selectProp(String(input.raceNo)),
            取得日時: dateProp(input.fetchedAt),
            取得元: textProp(input.source),
            プロンプトの版: textProp(input.promptVersion),
            モデル: textProp(input.model),
          },
          children: blocks.slice(0, CHILDREN_LIMIT),
        }),
      },
      this.fetchImpl,
    );
    const id = typeof created.id === "string" ? created.id : "";
    if (!id) throw new Error("notion_failed:fact_page_id_missing");
    if (blocks.length > CHILDREN_LIMIT) await appendChildren(this.env, id, blocks.slice(CHILDREN_LIMIT), this.fetchImpl);
    return id;
  }

  async writePrediction(input: PredictionWriteInput): Promise<string> {
    const blocks = markdownToBlocks(input.markdown);
    const properties: Record<string, unknown> = {
      名前: titleProp(input.raceName),
      日付: dateProp(input.date),
      競馬場: selectProp(input.venue),
      レース: selectProp(String(input.raceNo)),
      指数分布: textProp(input.indexDistribution),
      自信度: textProp(input.confidence),
      波乱度: textProp(input.upset),
      ファクト: { relation: [{ id: input.factPageId }] },
    };
    if (input.pageUrl) properties.URL = { url: input.pageUrl };
    const created = await notionFetch(
      this.env,
      "/pages",
      {
        method: "POST",
        body: JSON.stringify({
          parent: { database_id: this.env.NOTION_PREDICTION_DB_ID?.trim() },
          properties,
          children: blocks.slice(0, CHILDREN_LIMIT),
        }),
      },
      this.fetchImpl,
    );
    const id = typeof created.id === "string" ? created.id : "";
    if (!id) throw new Error("notion_failed:prediction_page_id_missing");
    if (blocks.length > CHILDREN_LIMIT) await appendChildren(this.env, id, blocks.slice(CHILDREN_LIMIT), this.fetchImpl);
    return id;
  }

  async linkFactToPrediction(factPageId: string, predictionPageId: string): Promise<void> {
    await notionFetch(
      this.env,
      `/pages/${factPageId}`,
      {
        method: "PATCH",
        body: JSON.stringify({
          properties: { 一次予想ページ: { relation: [{ id: predictionPageId }] } },
        }),
      },
      this.fetchImpl,
    );
  }
}
