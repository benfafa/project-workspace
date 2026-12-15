#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
unset DATABASE_URL APP_ORIGIN
export WORKSPACE_HOME="$(mktemp -d /tmp/workspace-cli.XXXXXXXX)"
export PORT=0 HOST=127.0.0.1
cleanup(){
  if [[ -n "${pid:-}" ]];then kill "$pid" 2>/dev/null || true; wait "$pid" || true; fi
  node scripts/local.mjs stop && rm -rf -- "$WORKSPACE_HOME"
}
trap cleanup EXIT
npm run migrate
openssl rand -hex 20 | npm run admin -- operator 管理员
npm run db:stop
node scripts/local.mjs start > "$WORKSPACE_HOME/start.log" &
pid=$!
for i in {1..60}; do
  base=$(grep -Eo 'http://127\.0\.0\.1:[0-9]+' "$WORKSPACE_HOME/start.log"|head -1 || true)
  if [[ -n "$base" ]]; then break; fi
  sleep .2
done
test -n "$base"
curl -fsS "$base/readyz"
curl -fsS "$base/" | grep -q '项目工作台'
test "$(curl -s -o /dev/null -w '%{http_code}' "$base/.git/config")" = 404
echo ' CLI 初始化、数据库重启和站点检查通过'
