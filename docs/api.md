# API

API の正本は [openapi.yaml](openapi.yaml)（OpenAPI 3.1.0）です。
パス、メソッド、認証、リクエストとレスポンス、エラー、Webhook、振る舞いの決まりは、そちらを見てください。

JavaScript が使えない環境では [api.html](api.html) を開いてください。

ベース URL は `<WORKER_HOST>`。実ホスト名はリポジトリに書きません。

いま本番では `grok_enabled` は true。初回の本番は 2027-01-04 開催分で、前日にキックする。

## 運用の流れ

1. 金・土 16:45 JST、または変則開催の前日の `/kick` で、Worker がデータ取得 Webhook（`fetch_race_data`）を送る。`/kick` は `POST` でも `GET` でもよい。翌日が開催日でない金・土の cron は起動しない。`grok_enabled` が false のときも送らない。変則開催の判定には `GET /meetings?date=` を使える。対象レースの決定には使わない。
2. 受け取ったルーチンは BASHIRA を取り、`POST /ingest` する。出馬表がまだなら、少し待って取り直す。
3. Worker がレースをキューへ積み、予想 Webhook（`predict_race`）を 1 レースずつ送る。
4. 受け取ったルーチンは次の順で動く。
   1. `course_cache.hit` が false なら、`GET /prompt?name=course_system` を取り、コースの特徴を書いて `PUT /course-features` する。
   2. `GET /race-card?race_key=` を取る。
   3. `GET /prompt?name=primary` を取る。
   4. 本文の Markdown、自信度、波乱度、指数分布、レース名、買い目の馬番、ファクト、プロンプトの版、モデルを作り、`POST /predictions` する。
5. Worker は本文の「指数ランキングと短評」へ複勝率（参考値）を併記してから予想を KV に保存し、`grok_enabled` が true なら Notion の一次予想ページとファクトページに書く。見出しが読めないときは本文をそのまま保存する。複勝率は買い目の判定には使わない。β は KV の `place_rate_beta`。無いときは 0.1321。

`jockey_trainer_stats` を `POST /ingest` で送ったときは、開催日ごとのキーへ保存する。省略したときの馬柱は、開催日の保存が無ければ KV の `stats:jockey_trainer:v1` を使う。`stats:jockey_trainer:v1` は、外部の運用作業が毎週金曜に Cloudflare API で直接書く。Worker に書き込み用 API はない。

一定時間たっても `POST /predictions` が無いレースは、同じ予想 Webhook を再送する。上限まで失敗したら、通知先へ `race_failed` を送る。

毎日 17:30 JST の時点で、翌日が開催日なのに取り込みが無いときは `data_missing` を送る。`grok_enabled` が false のときは送らない。
`/baba` と `/baba/latest` の取得に失敗したときは `baba_failed` を送る。

やり直しは `/run`。`POST` でも `GET` でもよい。切り戻しは `PUT /grok-enabled` で false にし、旧版の起動を戻す。
