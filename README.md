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

約束ごとは [docs/api.md](docs/api.md)、secret の名前は [docs/secrets.md](docs/secrets.md) にあります。

## 開発

```bash
npm install
npm test
npm run typecheck
```

デプロイはこの段階では行いません。

## デプロイの手順

Cloudflare の認証を用意してから行います。

1. `npm install`
2. `docs/secrets.md` の secret を `wrangler secret put` で入れる
3. Access で `/baba` と `/baba/latest` 以外をサービストークン必須にする
4. `npx wrangler deploy` する。KV とキューは ID を書いていないので、このとき作られる
5. 作られた ID が設定ファイルへ書き戻されたら、その差分はコミットしない
6. プロンプトを `PUT /prompt` で KV に入れる
7. `PUT /grok-enabled` で有効にする
8. ログで、馬場の取得元が国内になっているかを確かめる

切り戻すときは `grok_enabled` を false にします。

## まだやっていないこと

- Notion への書き込み。差し替え用の口だけがある
- KV の移行。`scripts/migrate-kv.sh` は雛形
