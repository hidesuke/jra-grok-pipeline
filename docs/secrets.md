# secret と var

値はリポジトリに置かない。Worker の secret か、デプロイ時の設定で渡す。

## secret

| 名前 | 用途 |
| --- | --- |
| `CF_ACCESS_TEAM_DOMAIN` | Access のチームドメイン。`https://<ACCESS_TEAM>.cloudflareaccess.com` の形。JWT の issuer と証明書の取得先。 |
| `CF_ACCESS_AUD` | Access アプリの AUD。複数あるときはカンマ区切り。 |
| `GROK_DATA_WEBHOOK_URL` | Grok Bot のデータ取得ルーチンの Webhook。 |
| `GROK_DATA_WEBHOOK_KEY` | データ取得 Webhook の Bearer。Worker が `Authorization: Bearer` を付ける。 |
| `GROK_PREDICT_WEBHOOK_URL` | Grok Bot の予想ルーチンの Webhook。 |
| `GROK_PREDICT_WEBHOOK_KEY` | 予想 Webhook の Bearer。 |
| `NOTIFY_WEBHOOK_URL` | 通知先。`race_failed`、`data_missing`、`baba_failed`。 |
| `NOTIFY_WEBHOOK_KEY` | 通知 Webhook の Bearer。 |
| `NOTION_TOKEN` | Notion API のトークン。 |
| `NOTION_PREDICTION_DB_ID` | 一次予想 DB の ID。テスト用 DB へ切り替えるときは、この値だけ入れ替える。 |
| `NOTION_FACT_DB_ID` | ファクト DB の ID。テスト用 DB へ切り替えるときは、この値だけ入れ替える。 |

`CF_ACCESS_TEAM_DOMAIN` と `CF_ACCESS_AUD` は、チーム名が推測できるので secret にする。var に置く場合も、リポジトリには書かない。

## var

| 名前 | 既定 | 用途 |
| --- | --- | --- |
| `CF_ACCESS_ALLOWED_SERVICE_TOKENS` | 空 | 許可する Service Token 名（JWT の `common_name`）。カンマ区切り。空なら、AUD が合うサービストークンを通す。 |
| `PREDICTION_TIMEOUT_SECONDS` | `900` | 予想が返らないときに再送するまでの秒数。 |
| `PREDICTION_MAX_ATTEMPTS` | `3` | 予想 Webhook の最大試行回数。尽きたら `race_failed`。 |
| `COURSE_PROMPT_NAME` | `course_system` | コースの特徴に使うプロンプト名。キャッシュキーの版はこのプロンプトの版。 |
| `PREDICTION_PROMPT_NAME` | `primary` | 一次予想のプロンプト名。`GET /race-card` が案内する。 |
| `PREDICTION_URL_TEMPLATE` | 空 | 一次予想ページの URL ひな形。`{race_key}` と `{date}` を置き換える。空なら URL プロパティは書かない。ホスト名はコードに書かない。 |

## バインディング

| 名前 | 用途 |
| --- | --- |
| `PIPELINE_KV` | 取り込みデータ、ジョブ、プロンプト、コースキャッシュ、`grok_enabled`、`place_rate_beta`、騎手・調教師成績。キーの一覧は README を見る。 |
| `RACE_QUEUE` | `race_key` だけを積むキュー。 |
| `SELF` | 自分の fetch。キューと cron から馬場を取るときに使う。 |

KV とキューの ID は `wrangler.jsonc` に書かない。新しく立ち上げるときは初回デプロイで wrangler が作る。本番の名前空間は既にある。

騎手・調教師成績 `stats:jockey_trainer:v1` と `stats:jockey_trainer:v1:prev` は、外部の運用作業が Cloudflare API で直接書く。Worker に書き込み用 API はない。`:prev` は退避用。馬柱は開催日キーと `stats:jockey_trainer:v1` を読む。
