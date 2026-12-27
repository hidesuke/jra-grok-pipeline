#!/usr/bin/env bash
# 古い Worker の KV から、騎手・調教師成績だけを新しい KV へ写す雛形。
# 実際の ID と認証は、実行する人が環境変数で渡す。このファイルには書かない。
#
# 必要な環境変数:
#   OLD_KV_NAMESPACE_ID  古い名前空間の ID
#   NEW_KV_NAMESPACE_ID  新しい名前空間の ID
#
# 写すキー:
#   stats:jockey_trainer:v1
#   stats:jockey_trainer:v1:prev
#
# 使い方の例:
#   OLD_KV_NAMESPACE_ID=... NEW_KV_NAMESPACE_ID=... bash scripts/migrate-kv.sh

set -euo pipefail

: "${OLD_KV_NAMESPACE_ID:?OLD_KV_NAMESPACE_ID を設定してください}"
: "${NEW_KV_NAMESPACE_ID:?NEW_KV_NAMESPACE_ID を設定してください}"

KEYS=(
  "stats:jockey_trainer:v1"
  "stats:jockey_trainer:v1:prev"
)

tmpdir="$(mktemp -d)"
trap 'rm -rf "$tmpdir"' EXIT

for key in "${KEYS[@]}"; do
  if npx wrangler kv key get "$key" --namespace-id "$OLD_KV_NAMESPACE_ID" --remote > "$tmpdir/value.json"; then
    npx wrangler kv key put "$key" --namespace-id "$NEW_KV_NAMESPACE_ID" --path "$tmpdir/value.json" --remote
    echo "copied $key"
  else
    echo "skip missing $key"
  fi
done

echo "件数とハッシュの照合は、移行後に手で行う。"
