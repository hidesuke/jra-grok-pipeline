# jra-grok-pipeline

Grok Bot 版の一次予想を受け持つ Cloudflare Worker です。古い Worker と Dify には依存しません。

この Worker は本番稼働中です。一次予想は Dify 版からこの Grok 版へ切り替え済みで、`grok_enabled` は true です。初回の本番は 2027-01-04 開催分で、前日にキックします。

ホスト名、Access のチーム名、KV やキューの ID、Webhook の URL は、このリポジトリに書きません。呼び出し先は `<WORKER_HOST>` と読み替えてください。

## できること

- 金・土 16:45 JST に、翌日が開催日ならデータ取得ルーチンを起動する。`grok_enabled` が false のときは起動しない
- 変則開催の前日は、`/kick` で同じ起動をする。`POST` でも `GET` でもよい
- 取り込んだレースをキューへ積み、1 レースずつ予想を依頼する
- 馬柱、プロンプト、コースの特徴のキャッシュを返す
- 毎日 17:30 JST に、翌日が開催日で取り込みが無いときデータ未着を見張る。`grok_enabled` が false のときは送らない
- `/baba` と `/baba/latest` で JRA 公式の馬場を返す
- 予想とファクトを Notion の一次予想 DB とファクト DB に書く
- `POST /predictions` で受け取った本文の「指数ランキングと短評」へ、指数から計算した複勝率（参考値）を併記する。買い目の判定には使わない
- `/run` で日付またはレースを指定してやり直す。`POST` でも `GET` でもよい
- `GET /meetings` で開催日かどうかを返す。対象レースの決定には使わない
- 予想の失敗、データ未着、馬場の取得失敗を通知する

`/baba` と `/baba/latest` 以外は、Cloudflare Access のサービストークンが必要です。

API の正本は [docs/openapi.yaml](docs/openapi.yaml)、運用の流れは [docs/api.md](docs/api.md)、secret の名前は [docs/secrets.md](docs/secrets.md) にあります。

JavaScript が使えない環境では [docs/api.html](docs/api.html) を開いてください。

## 開発

```bash
npm install
npm test
npm run coverage
npm run typecheck
npm run lint:openapi
npm run build:api-html
npm run dev
```

`docs/openapi.yaml` を変えて main に入ると、GitHub Actions が `docs/api.html` を再生成して自動コミットします。PR では、古い HTML をテストで検出します。手元で直すときは `npm run build:api-html` を実行します。

## 普段の更新

main へのマージで、Cloudflare Workers Builds が自動デプロイします。所要は約 1 分です。

PR のプレビュービルド（Workers Builds の PR チェック）は失敗します。既知で、影響はありません。

デプロイすると、`wrangler.jsonc` の observability 設定がダッシュボードを上書きします。Logs・Traces・Issues は `wrangler.jsonc` で管理します。ダッシュボードで変えても、次のデプロイで戻ります。

## KV

KV の移行は完了しています。騎手・調教師成績 `stats:jockey_trainer:v1` と `stats:jockey_trainer:v1:prev` は、この Worker の KV に入っています。以後は外部の運用作業が毎週金曜に Cloudflare API で直接書き込みます。Worker に、この成績を書く API はありません。出馬表は BASHIRA から取るので、出馬表 URL 用の seed は移行していません。

キー名と用途です。

| キー | 用途 |
| --- | --- |
| `grok_enabled` | 予想パイプラインの有効・無効 |
| `place_rate_beta` | 複勝率計算の β。無いとき、または数値でない・0 以下のときは 0.1321 |
| `stats:jockey_trainer:v1` | 騎手・調教師成績。開催日ごとの保存が無いときに馬柱が読む |
| `stats:jockey_trainer:v1:prev` | 直前の騎手・調教師成績。退避用。馬柱は開催日キーと `stats:jockey_trainer:v1` を読む |
| `stats:jockey_trainer:day:{date}` | 開催日ごとの騎手・調教師成績。`POST /ingest` で入る |
| `ingest:{date}` | その日の取り込み済み印 |
| `day:{date}` | その日の対象レース一覧 |
| `races:{date}` | その日のレース表 |
| `entries:{race_key}` | 出馬表と過去走 |
| `course_stats:{race_key}` | コース成績 |
| `career_stats:{race_key}` | 通算戦績 |
| `external_runs:{race_key}` | 海外成績 |
| `job:{race_key}` | 予想ジョブの進み具合 |
| `card:{race_key}` | 組み立てた馬柱 |
| `prediction:{race_key}` | 受け取った予想 |
| `notion:{race_key}` | Notion の予想ページとファクトページの ID |
| `prompt:{name}` | プロンプト |
| `course:{prompt_version}:{venue}:{surface}:{distance}:{course_side}` | コースの特徴のキャッシュ。TTL は 90 日 |

## 切り戻し

`grok_enabled` を false にし、旧版の起動を戻します。

## 新しく立ち上げるときの手順

Cloudflare の認証を用意してから行います。普段の更新は、上の「普段の更新」のとおりマージで自動デプロイします。

1. `npm install`
2. `docs/secrets.md` の secret を `wrangler secret put` で入れる
3. Access で `/baba` と `/baba/latest` 以外をサービストークン必須にする
4. `npx wrangler deploy` する。KV とキューは ID を書いていないので、このとき作られる
5. 作られた ID が設定ファイルへ書き戻されたら、その差分はコミットしない
6. Notion のトークンと、一次予想 DB・ファクト DB の ID を secret に入れる。テスト用へ切り替えるときは、この2つの ID だけ入れ替える
7. プロンプトを `PUT /prompt` で KV に入れる
8. 騎手・調教師成績 `stats:jockey_trainer:v1` と `stats:jockey_trainer:v1:prev` を KV に入れる。Worker に書き込み用 API はないので、Cloudflare API で直接書く
9. `PUT /grok-enabled` で有効にする
10. ログで、馬場の取得元が国内になっているかを確かめる
