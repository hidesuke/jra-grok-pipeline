/**
 * Notion への書き込み。
 * DB の ID とトークンは secret から読む。コードにも設定ファイルにも書かない。
 */

import type { Env } from "./env.ts";
import { markdownToBlocks, type NotionBlock } from "./notionMarkdown.ts";

const NOTION_API = "https://api.notion.com/v1";
const NOTION_VERSION = "2022-06-28";
/** ページ先頭への挿入だけ、`position.start` がある版を使う。ほかの呼び出しは 2022-06-28 のまま。 */
const NOTION_VERSION_INSERT_START = "2026-03-11";
const CHILDREN_LIMIT = 100;
const RATE_LIMIT_ATTEMPTS = 5;
const RATE_LIMIT_MAX_WAIT_MS = 15_000;
const MORNING_ODDS_HEADING = "朝の単勝オッズ";
const HEADING_TYPES = new Set(["heading_1", "heading_2", "heading_3"]);

export type NotionWriteMode = "updated" | "created";

export interface NotionPageIds {
  prediction_page_id?: string;
  fact_page_id?: string;
}

export interface SavedNotionPages {
  predictionPageId: string;
  factPageId: string;
  mode: NotionWriteMode;
}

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
  saveRacePages(
    existing: NotionPageIds | null,
    factInput: FactWriteInput,
    predictionInput: Omit<PredictionWriteInput, "factPageId">,
  ): Promise<SavedNotionPages>;
}

export class NotionHttpError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(`notion_failed:${message}`);
    this.name = "NotionHttpError";
    this.status = status;
  }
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

function factProperties(input: FactWriteInput): Record<string, unknown> {
  return {
    タイトル: titleProp(`${input.date} ${input.venue}${input.raceNo}R`),
    race_key: textProp(input.raceKey),
    開催日: dateProp(input.date),
    競馬場: selectProp(input.venue),
    レース番号: selectProp(String(input.raceNo)),
    取得日時: dateProp(input.fetchedAt),
    取得元: textProp(input.source),
    プロンプトの版: textProp(input.promptVersion),
    モデル: textProp(input.model),
  };
}

function predictionProperties(input: PredictionWriteInput): Record<string, unknown> {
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
  return properties;
}

function wait(ms: number): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function retryDelayMs(response: Response, attempt: number): number {
  const header = response.headers.get("Retry-After");
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(seconds * 1000, RATE_LIMIT_MAX_WAIT_MS);
    }
  }
  return Math.min(400 * 2 ** attempt, RATE_LIMIT_MAX_WAIT_MS);
}

async function notionFetch(
  env: Env,
  path: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  notionVersion = NOTION_VERSION,
): Promise<Record<string, unknown>> {
  const token = env.NOTION_TOKEN?.trim() ?? "";
  for (let attempt = 0; attempt < RATE_LIMIT_ATTEMPTS; attempt++) {
    const response = await fetchImpl(`${NOTION_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        "Notion-Version": notionVersion,
        "Content-Type": "application/json",
      },
    });
    if (response.status === 429 && attempt < RATE_LIMIT_ATTEMPTS - 1) {
      await wait(retryDelayMs(response, attempt));
      continue;
    }
    const body = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      const message = typeof body.message === "string" ? body.message : `HTTP ${response.status}`;
      throw new NotionHttpError(response.status, message);
    }
    return body;
  }
  throw new NotionHttpError(429, "rate_limited");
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

interface ChildBlock {
  id: string;
  type: string;
  headingText: string;
}

function richTextPlain(value: unknown): string {
  if (!Array.isArray(value)) return "";
  return value
    .map((item) => {
      if (!item || typeof item !== "object") return "";
      const rec = item as { plain_text?: unknown; text?: { content?: unknown } };
      if (typeof rec.plain_text === "string") return rec.plain_text;
      if (typeof rec.text?.content === "string") return rec.text.content;
      return "";
    })
    .join("");
}

function headingTextOf(block: Record<string, unknown>, type: string): string {
  if (!HEADING_TYPES.has(type)) return "";
  const payload = block[type];
  if (!payload || typeof payload !== "object") return "";
  return richTextPlain((payload as { rich_text?: unknown }).rich_text).trim();
}

function isMorningOddsHeading(block: ChildBlock): boolean {
  return HEADING_TYPES.has(block.type) && block.headingText === MORNING_ODDS_HEADING;
}

function childIdsFromAppend(body: Record<string, unknown>): string[] {
  const results = Array.isArray(body.results) ? body.results : [];
  const ids: string[] = [];
  for (const item of results) {
    const id = (item as { id?: unknown }).id;
    if (typeof id === "string" && id) ids.push(id);
  }
  return ids;
}

/** 子ブロックをページングして全部集める。削除は集めたあとに行う。 */
async function listChildBlocks(env: Env, pageId: string, fetchImpl: typeof fetch): Promise<ChildBlock[]> {
  const blocks: ChildBlock[] = [];
  let cursor: string | undefined;
  do {
    const params = new URLSearchParams({ page_size: String(CHILDREN_LIMIT) });
    if (cursor) params.set("start_cursor", cursor);
    const body = await notionFetch(env, `/blocks/${pageId}/children?${params.toString()}`, { method: "GET" }, fetchImpl);
    const results = Array.isArray(body.results) ? body.results : [];
    for (const item of results) {
      if (!item || typeof item !== "object") continue;
      const rec = item as Record<string, unknown>;
      const id = rec.id;
      if (typeof id !== "string" || !id) continue;
      const type = typeof rec.type === "string" ? rec.type : "";
      blocks.push({ id, type, headingText: headingTextOf(rec, type) });
    }
    const hasMore = body.has_more === true;
    const next = typeof body.next_cursor === "string" ? body.next_cursor : "";
    cursor = hasMore && next ? next : undefined;
  } while (cursor);
  return blocks;
}

async function listChildIds(env: Env, pageId: string, fetchImpl: typeof fetch): Promise<string[]> {
  const blocks = await listChildBlocks(env, pageId, fetchImpl);
  return blocks.map((block) => block.id);
}

async function deleteBlocks(env: Env, ids: string[], fetchImpl: typeof fetch): Promise<void> {
  for (const id of ids) {
    await notionFetch(env, `/blocks/${id}`, { method: "DELETE" }, fetchImpl);
  }
}

async function clearBlockChildren(env: Env, pageId: string, fetchImpl: typeof fetch): Promise<void> {
  const ids = await listChildIds(env, pageId, fetchImpl);
  await deleteBlocks(env, ids, fetchImpl);
}

async function replacePageBody(env: Env, pageId: string, markdown: string, fetchImpl: typeof fetch): Promise<void> {
  await clearBlockChildren(env, pageId, fetchImpl);
  const blocks = markdownToBlocks(markdown);
  if (blocks.length > 0) await appendChildren(env, pageId, blocks, fetchImpl);
}

/**
 * 保存見出しの直前へ新しい本文を入れる。
 * 直前ブロックがあるときは `after` でつなぎ、100 件を超えたら直前に入れた末尾を次の `after` にする。
 * 見出しが先頭のときは `after` で先頭へ入れられないので、先頭挿入を使う。
 */
async function insertChildrenBeforeKept(
  env: Env,
  pageId: string,
  blocks: NotionBlock[],
  predecessorId: string | null,
  fetchImpl: typeof fetch,
): Promise<void> {
  let afterId = predecessorId;
  let insertAtStart = predecessorId == null;
  for (let i = 0; i < blocks.length; i += CHILDREN_LIMIT) {
    const chunk = blocks.slice(i, i + CHILDREN_LIMIT);
    const payload: Record<string, unknown> = { children: chunk };
    let version = NOTION_VERSION;
    if (insertAtStart) {
      payload.position = { type: "start" };
      version = NOTION_VERSION_INSERT_START;
    } else if (afterId) {
      payload.after = afterId;
    }
    const body = await notionFetch(
      env,
      `/blocks/${pageId}/children`,
      { method: "PATCH", body: JSON.stringify(payload) },
      fetchImpl,
      version,
    );
    const created = childIdsFromAppend(body);
    if (created.length === 0) throw new Error("notion_failed:inserted_block_id_missing");
    afterId = created[created.length - 1] ?? afterId;
    insertAtStart = false;
  }
}

/**
 * ファクトページの本文を書き直す。
 * 「朝の単勝オッズ」見出しがあれば、そのブロック以降は残し、新しい本文をその前へ入れる。
 */
async function replaceFactPageBody(env: Env, pageId: string, markdown: string, fetchImpl: typeof fetch): Promise<void> {
  const children = await listChildBlocks(env, pageId, fetchImpl);
  const headingIndex = children.findIndex(isMorningOddsHeading);
  const blocks = markdownToBlocks(markdown);

  if (headingIndex < 0) {
    await deleteBlocks(
      env,
      children.map((block) => block.id),
      fetchImpl,
    );
    if (blocks.length > 0) await appendChildren(env, pageId, blocks, fetchImpl);
    return;
  }

  const predecessorId = headingIndex > 0 ? (children[headingIndex - 1]?.id ?? null) : null;
  if (blocks.length > 0) {
    await insertChildrenBeforeKept(env, pageId, blocks, predecessorId, fetchImpl);
  }
  await deleteBlocks(
    env,
    children.slice(0, headingIndex).map((block) => block.id),
    fetchImpl,
  );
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

  /** ページが生きていれば true。404 と archived / in_trash は false。 */
  async isPageActive(pageId: string): Promise<boolean> {
    try {
      const page = await notionFetch(this.env, `/pages/${pageId}`, { method: "GET" }, this.fetchImpl);
      return page.archived !== true && page.in_trash !== true;
    } catch (error) {
      if (error instanceof NotionHttpError && error.status === 404) return false;
      throw error;
    }
  }

  async writeFacts(input: FactWriteInput): Promise<string> {
    const existing = await findFactPageId(this.env, input.raceKey, this.fetchImpl);
    if (existing && (await this.isPageActive(existing))) {
      await this.updateFacts(existing, input);
      return existing;
    }
    return this.createFacts(input);
  }

  async createFacts(input: FactWriteInput): Promise<string> {
    const blocks = markdownToBlocks(input.markdown);
    const created = await notionFetch(
      this.env,
      "/pages",
      {
        method: "POST",
        body: JSON.stringify({
          parent: { database_id: this.env.NOTION_FACT_DB_ID?.trim() },
          properties: factProperties(input),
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

  async updateFacts(pageId: string, input: FactWriteInput): Promise<void> {
    await notionFetch(
      this.env,
      `/pages/${pageId}`,
      { method: "PATCH", body: JSON.stringify({ properties: factProperties(input) }) },
      this.fetchImpl,
    );
    await replaceFactPageBody(this.env, pageId, input.markdown, this.fetchImpl);
  }

  async writePrediction(input: PredictionWriteInput): Promise<string> {
    const blocks = markdownToBlocks(input.markdown);
    const created = await notionFetch(
      this.env,
      "/pages",
      {
        method: "POST",
        body: JSON.stringify({
          parent: { database_id: this.env.NOTION_PREDICTION_DB_ID?.trim() },
          properties: predictionProperties(input),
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

  async updatePrediction(pageId: string, input: PredictionWriteInput): Promise<void> {
    await notionFetch(
      this.env,
      `/pages/${pageId}`,
      { method: "PATCH", body: JSON.stringify({ properties: predictionProperties(input) }) },
      this.fetchImpl,
    );
    await replacePageBody(this.env, pageId, input.markdown, this.fetchImpl);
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

  /**
   * KV のページ ID があれば更新する。
   * アーカイブ済み・削除済みなら、そのページは新規作成に切り替える。
   */
  async saveRacePages(
    existing: NotionPageIds | null,
    factInput: FactWriteInput,
    predictionInput: Omit<PredictionWriteInput, "factPageId">,
  ): Promise<SavedNotionPages> {
    const existingFactId = existing?.fact_page_id?.trim() ?? "";
    const existingPredictionId = existing?.prediction_page_id?.trim() ?? "";
    const factActive = existingFactId ? await this.isPageActive(existingFactId) : false;
    const predictionActive = existingPredictionId ? await this.isPageActive(existingPredictionId) : false;

    let factPageId: string;
    let factUpdated = false;
    if (factActive) {
      await this.updateFacts(existingFactId, factInput);
      factPageId = existingFactId;
      factUpdated = true;
    } else {
      factPageId = await this.writeFacts(factInput);
      factUpdated = false;
    }

    const fullPrediction: PredictionWriteInput = { ...predictionInput, factPageId };
    let predictionPageId: string;
    let predictionUpdated = false;
    if (predictionActive) {
      await this.updatePrediction(existingPredictionId, fullPrediction);
      predictionPageId = existingPredictionId;
      predictionUpdated = true;
    } else {
      predictionPageId = await this.writePrediction(fullPrediction);
    }

    await this.linkFactToPrediction(factPageId, predictionPageId);
    return {
      predictionPageId,
      factPageId,
      mode: factUpdated && predictionUpdated ? "updated" : "created",
    };
  }
}
