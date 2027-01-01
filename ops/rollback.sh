#!/usr/bin/env bash
set -euo pipefail
: "${RELEASE_DIR:?private path on release host}"
target="${1:-$(cat "$RELEASE_DIR/previous" 2>/dev/null || true)}"
if [ -z "$target" ]; then
  echo "No previous image recorded in $RELEASE_DIR/previous" >&2
  exit 1
fi
cp "$RELEASE_DIR/.env" .env
docker pull "$target"
IMAGE="$target" docker compose -p postmark up -d --no-build --wait --wait-timeout 150
docker compose -p postmark exec -T edge nginx -s reload
curl -fsS --retry 5 --retry-connrefused http://127.0.0.1:8080/health
printf '%s\n' "$target" > "$RELEASE_DIR/active"
echo "Rolled back to $target"
