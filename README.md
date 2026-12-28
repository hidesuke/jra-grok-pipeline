# jra-grok-pipeline

Grok Bot 版の一次予想を受け持つ Cloudflare Worker です。古い Worker と Dify には依存しません。

ホスト名、Access のチーム名、KV やキューの ID、Webhook の URL は、このリポジトリに書きません。呼び出し先は `<WORKER_HOST>` と読み替えてください。

## できること

- 金・土 16:45 JST に、Grok Bot のデータ取得ルーチンを起動する
- 変則開催の前日は、`POST /kick` で同じ起動をする
- 取り込んだレースをキューへ積み、1 レースずつ予想を依頼する
- 馬柱、プロンプト、コースの特徴のキャッシュを返す
- 17:30 JST にデータ未着を見張る
- `/baba` と `/baba/latest` で JRA 公式の馬場を返す
- 予想とファクトを Notion の一次予想 DB とファクト DB に書く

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
```

デプロイはこの段階では行いません。

## デプロイの手順

Cloudflare の認証を用意してから行います。

1. `npm install`
2. `docs/secrets.md` の secret を `wrangler secret put` で入れる
3. Access で `/baba` と `/baba/latest` 以外をサービストークン必須にする
4. `npx wrangler deploy` する。KV とキューは ID を書いていないので、このとき作られる
5. 作られた ID が設定ファイルへ書き戻されたら、その差分はコミットしない
6. Notion のトークンと、一次予想 DB・ファクト DB の ID を secret に入れる。テスト用へ切り替えるときは、この2つの ID だけ入れ替える
7. プロンプトを `PUT /prompt` で KV に入れる
8. `PUT /grok-enabled` で有効にする
9. ログで、馬場の取得元が国内になっているかを確かめる

切り戻すときは `grok_enabled` を false にします。

## まだやっていないこと

- KV の移行。`scripts/migrate-kv.sh` は雛形
