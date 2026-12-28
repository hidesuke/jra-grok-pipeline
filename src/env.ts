/**
 * キューに積む本文。
 * 通常経路は race_key だけ。手動実行のやり直しだけ generation を載せる。
 */
export interface RaceQueueMessage {
  race_key: string;
  generation?: number;
}

export interface Env {
  PIPELINE_KV: KVNamespace;
  RACE_QUEUE: Queue<RaceQueueMessage>;
  /** 自分自身の fetch。馬場はここ経由で取る。 */
  SELF: Fetcher;
  /** Access のチームドメイン。例: https://<ACCESS_TEAM>.cloudflareaccess.com */
  CF_ACCESS_TEAM_DOMAIN?: string;
  /** Access アプリの AUD。複数あるときはカンマ区切り。 */
  CF_ACCESS_AUD?: string;
  /** 許可する Service Token 名（JWT の common_name）。カンマ区切り。空なら名前では絞らない。 */
  CF_ACCESS_ALLOWED_SERVICE_TOKENS?: string;
  /** Grok Bot のデータ取得ルーチンの Webhook。 */
  GROK_DATA_WEBHOOK_URL?: string;
  /** データ取得 Webhook の Bearer。 */
  GROK_DATA_WEBHOOK_KEY?: string;
  /** Grok Bot の予想ルーチンの Webhook。 */
  GROK_PREDICT_WEBHOOK_URL?: string;
  /** 予想 Webhook の Bearer。 */
  GROK_PREDICT_WEBHOOK_KEY?: string;
  /** 競馬運用への通知 Webhook。 */
  NOTIFY_WEBHOOK_URL?: string;
  /** 通知 Webhook の Bearer。 */
  NOTIFY_WEBHOOK_KEY?: string;
  /** Notion API のトークン。 */
  NOTION_TOKEN?: string;
  /** 一次予想 DB の ID。テスト用へ切り替えるときはこの値だけ入れ替える。 */
  NOTION_PREDICTION_DB_ID?: string;
  /** ファクト DB の ID。テスト用へ切り替えるときはこの値だけ入れ替える。 */
  NOTION_FACT_DB_ID?: string;
  /** 一次予想の URL ひな形。`{race_key}` と `{date}` を置き換える。空なら URL は書かない。 */
  PREDICTION_URL_TEMPLATE?: string;
  PREDICTION_TIMEOUT_SECONDS?: string;
  PREDICTION_MAX_ATTEMPTS?: string;
  COURSE_PROMPT_NAME?: string;
  PREDICTION_PROMPT_NAME?: string;
}
