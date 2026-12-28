# Grok Bot との約束

ベース URL は `<WORKER_HOST>`。`/baba` と `/baba/latest` 以外は、Cloudflare Access のサービストークンを付ける。Worker は `Cf-Access-Jwt-Assertion` を検証する。

日付は `YYYY-MM-DD`。`race_key` は `YYYYMMDD-場コード2桁-レース番号2桁`。例: `20261227-06-11`。

## 認証

Access の前段が付けた JWT を Worker でも確かめる。見る項目は署名、`iss`、`aud`、`exp`。サービストークンの JWT は `email` が無く `common_name` がある。

## POST /ingest

Grok Bot が BASHIRA から取ったデータを送る。対象レースは `races` の行どおり。`race_status` が `canceled` の行は外す。

### リクエスト

```json
{
  "date": "2026-12-27",
  "source": "grok-data",
  "races": {
    "columns": ["race_status", "race_meeting_date", "race_track", "race_number", "race_name_main", "grade", "race_condition", "race_type", "weight_type", "surface", "distance", "course_side", "turn_direction", "post_time", "race_id", "number_of_runners", "weather", "track_condition"],
    "rows": []
  },
  "entries": {
    "20261227-06-11": {
      "columns": ["race_meeting_date", "race_track", "race_number", "horse_number", "horse_name"],
      "rows": []
    }
  },
  "career_stats": {
    "20261227-06-11": [
      {
        "horse_name": "テストホースA",
        "starts": 12,
        "record": [7, 2, 0, 3]
      }
    ]
  },
  "external_runs": {
    "20261227-06-11": [
      {
        "horse_name": "テストホース海外",
        "trainer_country": "フランス",
        "pedigree": { "sire": "テスト父", "dam": "テスト母", "broodmare_sire": "テスト母父" },
        "career": { "starts": 20, "record": [8, 3, 2, 7] },
        "runs": [
          {
            "date": "2025-07-26",
            "country": "イギリス",
            "track": "アスコット",
            "race_name": "テスト国際G1",
            "grade": "G1",
            "surface": "芝",
            "distance": 2390,
            "going": "良",
            "runners": 11,
            "finish": 1,
            "margin": "クビ",
            "jockey": "騎手海外",
            "weight_kg": 60.5
          }
        ],
        "sources": ["https://example.com/overseas"],
        "note": "任意の補足"
      }
    ]
  },
  "course_stats": {
    "20261227-06-11": [
      {
        "horse_name": "テストホースA",
        "same_course": [0, 0, 0, 0, 0, 1],
        "related_course": [0, 0, 0, 1, 0, 1],
        "same_venue": [0, 0, 0, 0, 1, 3]
      }
    ]
  },
  "jockey_trainer_stats": {
    "schema_version": 1,
    "updated_at": "2026-12-26T12:00:00+09:00",
    "data_through": "2026-12-21",
    "source": "bashira",
    "jockeys": {},
    "trainers": {}
  }
}
```

- `races` は `get_races` の応答をそのまま入れる。`tool_version` は 1。
- `entries` のキーは `race_key`。値は、そのレースで `get_entries` に `recent_runs: { "runs": 10 }` を付けた応答。今回の出走と、各馬の過去最大 10 走が入る。
- `career_stats` は `get_stats` で馬ごとに数えた通算戦績。省略できる。無い馬は、出馬表の `career_starts` があればそれを出し、無ければ `-`。
- `course_stats` は `get_stats` で馬ごとに数えた成績。`same_course`、`related_course`、`same_venue` はそれぞれ省略できる。入っているものは長さ 6 の整数配列。数え方はキャリア全体の JRA 確定走（取消・除外を除く）。欠けた項目は馬柱とファクトで `-`。3 つとも無い馬だけ「コース成績なし」。
- `jockey_trainer_stats` は開催日ごとに 1 回。騎手・調教師の名前をキーにした成績。省略できる。省略時は KV の `stats:jockey_trainer:v1` を使う。
- `external_runs` は任意。キーは `race_key`、値は馬ごとの配列。BASHIRA に無い海外の戦績や血統を、データ取得側が Web で調べて入れる。どの項目も省略できる。型が合わない要素は捨て、取り込みは落とさない。`runs` は最大 10 件で、新しい順に並べ直す。省略したレースは空として保存する。
- `force` は省略できる。`true` のときだけ、既存ジョブの状態を問わず全レースを `queued` に戻して積み直す。手動のやり直し用。省略時と `false` は同じ。

足りない列があっても取り込みは落ちない。馬柱では `-` か「なし」になる。

### BASHIRA で取れるか

| 項目 | 取れるか | 取り方 |
| --- | --- | --- |
| 血統（父、母、母父） | 取れる | `get_entries` の `sire_name`、`dam_name`、`broodmare_sire_name`。`recent_runs` の行にも付く。 |
| 通算戦績 | 取れる | 着度数は `get_stats`。`dimensions: ["horse_name"]`、`metrics` で `official_result` が 1、2、3、4 以上の件数。`starts` は有効走の数。`get_entries` の `career_starts` は出走数だけで、取消・除外も含む。着度数の代わりにはしない。 |
| 過去走のグレード（クラス） | 取れる | `get_entries` の `grade` と `race_condition`。`recent_runs` の過去走にも付く。 |
| 斤量種別 | 取れる | `get_races` と `get_entries` の `weight_type`。値は ハンデ、別定、馬齢、定量。 |
| 当該コース・当該競馬場の通算成績 | 取れる | `get_stats`。当該コースは `race_track`、`surface`、`distance`。内外を分けるときは `course_side` も付ける。当該競馬場は `race_track`。 |
| 関連コースの通算成績 | 集計は取れる | 関連コースの範囲は BASHIRA の列ではない。コース分析で決めた条件を `get_stats` の filters にする。 |

`career_stats[].record` は左から 1着、2着、3着、4着以下。`starts` は `get_stats` の `starts`。

`course_stats` の 6 つの数字は、左から 1着、2着、3着、4着、5着、6着以下、として馬柱に出す。**要確認。** 以前の約束では並びの意味を固定していなかった。

`get_races` で取る列の最低限: `race_status`, `race_meeting_date`, `race_track`, `race_number`, `race_name_main`, `grade`, `race_condition`, `race_type`, `weight_type`, `surface`, `distance`, `course_side`, `turn_direction`, `post_time`, `race_id`, `number_of_runners`, `weather`, `track_condition`。

`get_entries` で取る列の最低限: `entry_status`, `race_meeting_date`, `race_track`, `race_number`, `race_name_main`, `horse_number`, `bracket_number`, `horse_name`, `horse_sex`, `horse_age`, `jockey_name`, `trainer_name`, `weight_to_carry_kg`, `weight_type`, `sire_name`, `dam_name`, `broodmare_sire_name`, `career_starts`, `horse_weight`, `horse_weight_difference_with_previous_race`, `official_result`, `finish_time_sec`, `time_difference_with_winner_sec`, `first_corner_position`, `second_corner_position`, `third_corner_position`, `fourth_corner_position`, `last_3f_sec`, `last_3f_rank`, `days_since_last_race`, `blinker`, `surface`, `distance`, `track_condition`, `weather`, `scheduled_horse_count`, `win_odds`, `win_odds_rank`, `grade`, `race_condition`, `race_abnormality`。

`get_stats` の通算とコース成績は、`local_overseas_type` を `JRA` にし、`race_abnormality` を `異常なし` と `降着` にする。取消・除外を除く。

### 応答

```json
{
  "ok": true,
  "date": "2026-12-27",
  "race_keys": ["20261227-06-11"],
  "enqueued": 1,
  "skipped_existing": [],
  "grok_enabled": true
}
```

同じ日付の取り込みが再度届いても、予想中・完了済み・失敗済みのレースはやり直さない。

- ジョブが無いレースは、これまでどおり `queued` で作り、キューへ積む。
- 既存ジョブの `status` が `queued` なら、ジョブの中身は維持する。`last_error` が `grok_disabled` なら消してよい。キューには積む。重複配信はキュー処理側で吸収する。完了済みと失敗済みは飛ばし、予想中はタイムアウトまで待つ。
- 既存ジョブの `status` が `dispatched` / `completed` / `failed` なら、ジョブは上書きせず、キューにも積まない。その `race_key` は `skipped_existing` に入る。出馬表、コース成績、海外成績などの KV 更新は行う。
- `force` が `true` のときだけ、全レースを `queued`・`attempts` 0 に戻して積み直す。このとき `skipped_existing` は空。
- `enqueued` は実際にキューへ積んだ数。積まなかった既存レースは含めない。

`grok_enabled` が false のときは保存だけして、キューには積まない。`enqueued` は 0。積む対象だったジョブの `last_error` は `grok_disabled`。既存の予想中・完了済み・失敗済みジョブはそのまま残す。

キューの処理中に `grok_enabled` が false と読めても、メッセージは捨てない。90 秒遅らせて積み直し、最大 5 回。そのあいだ `last_error` は `grok_disabled_waiting`。上限を超えたら `grok_disabled` を残して ack する。

## GET /races?date=

```json
{
  "date": "2026-12-27",
  "race_keys": ["20261227-06-11"],
  "ingested_at": "2026-12-26T07:50:00.000Z"
}
```

未取り込みなら 404。

## GET /race-card?race_key=

馬柱の Markdown。人気とオッズは `-`。血統、通算戦績、斤量種別、過去走のグレードとクラス、コース成績を含める。コース成績は一次予想の本文には載せない。予想の判断に使う。ファクトのページにも載せる。馬場は、この fetch の中で JRA 公式から取る。

`external_runs` がある馬は、過去走の節に「海外成績（Web調査）」を並べ、出典も付ける。BASHIRA の過去走と日付が同じ走は、BASHIRA を残して Web 側は出さない。出馬表の父・母・母父が空のときだけ、`pedigree` で埋め、「（Web調査）」と付ける。`career` があるときは「海外含む通算（Web調査）」を併記する。ファクト本文は馬柱と同じ内容を使う。

```json
{
  "race_key": "20261227-06-11",
  "markdown": "# 2026-12-27 中山11R 有馬記念\n...",
  "course_cache": {
    "hit": false,
    "key": "course:1.0:中山:芝:2500:内",
    "prompt_name": "course_system",
    "prompt_version": "1.0",
    "text": null
  },
  "prediction_prompt_name": "primary"
}
```

`course_cache.hit` が false なら、予想の前にコースの特徴を調べ、`PUT /course-features` で保存する。保存後にもう一度 `/race-card` を取ると、本文に特徴が入る。

## GET /prompt?name=

```json
{
  "name": "primary",
  "version": "1.0",
  "body": "……",
  "updated_at": "2026-12-26T00:00:00.000Z"
}
```

配布は `PUT /prompt`。本文は `{ "name", "version", "body" }`。

## PUT /course-features

```json
{
  "prompt_version": "1.0",
  "venue": "中山",
  "surface": "芝",
  "distance": 2500,
  "course_side": "内",
  "text": "コースの特徴の本文"
}
```

キーは `course:{prompt_version}:{venue}:{surface}:{distance}:{course_side}`。TTL は 90 日。

`GET /course-features?prompt_version=&venue=&surface=&distance=&course_side=` で読む。無いときは `{ "hit": false, "key": "..." }`。

## POST /predictions

Grok Bot が返す値。Worker は KV に保存し、`grok_enabled` が true なら Notion に書く。

```json
{
  "race_key": "20261227-06-11",
  "race_name": "有馬記念",
  "markdown": "## レース情報\n...\n## レース総合判定\n...\n## 競馬新聞風印予想\n...\n## 買い目推奨・馬券戦術\n1-5-8\n## 予想の観点・注目ポイント\n...\n## 関連コース\n...\n## 展開予想\n...\n## 指数ランキングと短評\n...\n---\n## 版のフッター\nプロンプト 1.0 / grok",
  "confidence": "B",
  "upset": "中波乱",
  "index_distribution": "指数分布ステータスの値",
  "bets": [1, 5, 8],
  "facts": {
    "summary": "ファクトの要約"
  },
  "prompt_version": "1.0",
  "model": "grok"
}
```

- `race_name`: レース名。一次予想ページのタイトル。
- `markdown`: 一次予想の本文。見出しは次の順で、`##` で書く。
  1. レース情報
  2. レース総合判定
  3. 競馬新聞風印予想
  4. 買い目推奨・馬券戦術（買い目は馬番で書く）
  5. 予想の観点・注目ポイント
  6. 関連コース
  7. 展開予想
  8. 指数ランキングと短評
  9. 区切り線（`---`）
  10. 版のフッター（見出し `## 版のフッター`）
- `confidence`: 自信度。`A` / `B` / `C`。`【】` は付けない。
- `upset`: 波乱度。`堅実` / `中波乱` / `大波乱`。`【】` は付けない。
- `index_distribution`: 指数分布。本文の「指数分布ステータス」と同じ値。
- `bets`: 買い目推奨の馬番。1 以上 18 以下の整数の配列。
- `facts`: ファクト。Worker は保存し、ファクトページの本文にも入れる。
- `prompt_version`: 使ったプロンプトの版。
- `model`: 使ったモデル名。

見出しがこの順でない、自信度や波乱度が違う、ときは 400。

Worker は見出しを Notion の heading ブロックにする。`#` は heading_1、`##` は heading_2、`###` は heading_3、`####` は heading_4。`#####` 以上は heading_4 に丸める。フェンス付きコード（` ``` ` または `~~~`）は code ブロックにする。言語は Notion が受け付ける値に直し、`mermaid` はそのまま、未知の言語は `plain text`。コードの中では見出しやリストを解釈しない。あとからほかの Bot が、先頭に「結果」、買い目の直後に「二次（深掘り）」、末尾に「パドック診断後」を差し込む。

ファクトページの本文には、`/race-card` が作った馬柱、過去10走、当該コース・関連コース・当該競馬場の成績、それに `facts` を入れる。

一次予想ページの「予想結果」「馬券結果」「メモ」は書かない。URL は `PREDICTION_URL_TEMPLATE` があるときだけ入れる。

応答:

```json
{
  "ok": true,
  "race_key": "20261227-06-11",
  "stored": true,
  "notion_written": true,
  "notion_mode": "created",
  "grok_enabled": true,
  "skipped_notion_reason": null
}
```

`grok_enabled` が false のときは Notion に書かない。`skipped_notion_reason` は `grok_disabled`。このとき `notion_written` は false、`notion_mode` は null。Notion の secret が無いときは 503。書き込みに失敗したときは 502 で、ジョブは完了にしない。

同じ `race_key` の予想ページ ID とファクトページ ID が KV にあるときは、そのページを更新する。プロパティを上書きする。予想ページの本文は、既存の子ブロックをページングして全部削除（アーカイブ）してから、新しい本文を足す。ファクトページは、子ブロックの種類と見出しテキストを読み、最初の「朝の単勝オッズ」見出し（heading_1 / heading_2 / heading_3、前後の空白は無視）より前だけを削除する。新しい本文は残した見出しより前へ入れる。見出しが無いときは、これまでどおり全部消して書き直す。リレーションは張り直して維持する。`notion_mode` は `"updated"`。

KV のページ ID があっても、Notion 上でアーカイブ済み、または削除済み（404）なら、そのページは新規作成に切り替え、KV の ID を書き換える。両方とも新しく作ったとき、または片方でも作り直したときは `notion_mode` は `"created"`。

`notion_written` は、実際に Notion へ書けたときだけ true。既存 ID があるだけでは true にしない。子ブロックの取得と削除、ほかの Notion 呼び出しは、429 のとき `Retry-After` を見てやり直す。

## GET /jobs と POST /jobs

`GET /jobs?date=2026-12-27` はその日のジョブ一覧。`GET /jobs?race_key=` は 1 件。`POST /jobs` は `{ "race_key": "..." }` で 1 件を返す。

ジョブの `status` は `queued` / `dispatched` / `completed` / `failed`。

## POST /kick

変則開催の前日に、競馬運用のルーチンが呼ぶ。本文は `{ "date": "2027-01-04" }`。`date` は開催日。省略時は JST の翌日。

`grok_enabled` が true なら、データ取得 Webhook を叩く。

## POST /run

手動実行。やり直しが目的。`{ "date": "2026-12-27", "race_key": "20261227-06-11" }`。

- `race_key` がある: そのレースだけキューへ戻す。
- その日のデータがある: その日のレースを積み直す。
- データが無い: データ取得 Webhook を叩く。

対象レースのジョブは、`completed` / `failed` / `grok_disabled` を問わず初期状態に戻す。`attempts` は 0、`last_error` は null、`completed_at` と `dispatched_at` は無し、`disabled_retries` は 0。そのうえでキューへ積み、予想 Webhook を必ず飛ばす。

キューのメッセージには手動実行の `generation` を載せる。コンシューマーは、その世代のジョブなら完了済みでも処理を進める。`generation` の無いメッセージは、これまでどおり完了済み・失敗済みを飛ばす。cron と `/ingest` の重複配信対策は変えない。

## GET /grok-enabled と PUT /grok-enabled

`PUT` の本文は `{ "grok_enabled": true }`。未設定は false。

## GET /meetings?date=

開催表を見る。`{ "date": "2027-01-04", "meeting": true }`。対象レースの決定には使わない。

## GET /baba と GET /baba/latest

認証なし。JRA 公式からその場で取る。失敗時は 502。古い値は返さない。

## Webhook

Worker から Grok Bot へ送る。`Authorization: Bearer <secret>`。

### データ取得

```json
{
  "type": "fetch_race_data",
  "date": "2026-12-27",
  "source": "cron"
}
```

`source` は `cron` / `kick` / `run`。受け取ったルーチンは BASHIRA を取り、`POST /ingest` する。出馬表がまだなら、少し待って取り直す。

### 予想

```json
{
  "type": "predict_race",
  "race_key": "20261227-06-11",
  "date": "2026-12-27",
  "attempt": 1,
  "course_cache": {
    "hit": false,
    "key": "course:1.0:中山:芝:2500:内",
    "prompt_version": "1.0"
  }
}
```

受け取ったルーチンは次の順で動く。

1. `course_cache.hit` が false なら、`GET /prompt?name=course_system` を取り、コースの特徴を書いて `PUT /course-features` する。
2. `GET /race-card?race_key=` を取る。
3. `GET /prompt?name=primary` を取る。
4. 本文の Markdown、自信度、波乱度、指数分布、レース名、買い目の馬番、ファクト、プロンプトの版、モデルを作り、`POST /predictions` する。

一定時間たっても `POST /predictions` が無いレースは、同じ Webhook を再送する。上限まで失敗したら、競馬運用へ `race_failed` を送る。

## 通知

競馬運用へ送る。

```json
{
  "type": "race_failed",
  "pipeline": "jra-grok-pipeline",
  "race_key": "20261227-06-11",
  "attempts": 3,
  "error": "prediction_timeout",
  "occurred_at_jst": "2026-12-26T18:00:00+09:00"
}
```

`type` は `race_failed` / `data_missing` / `baba_failed`。`data_missing` は 17:30 JST の時点で、翌日が開催日なのに取り込みが無いとき。
