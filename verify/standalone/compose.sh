#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export POSTGRES_PASSWORD=$(openssl rand -hex 32)
export WORKSPACE_PORT=0 COOKIE_SECURE=0 APP_ORIGIN=''
project=workspace-check-$(openssl rand -hex 6)
compose(){ docker compose -f deploy/standalone/compose.yaml -p "$project" "$@"; }
trap 'compose down --volumes --remove-orphans' EXIT
compose up --build --wait --wait-timeout 120
base=http://$(compose port app 4273)
curl -fsS "$base/readyz"
curl -fsS "$base/pages/tasks.js" |grep 'function taskDetail' >/dev/null
pwd=$(openssl rand -hex 16)
printf '%s\n' "$pwd" | compose exec -T app node dist/cli.js admin operator 管理员
compose restart app
compose up --wait --wait-timeout 60
base=http://$(compose port app 4273)
printf '{"username":"operator","password":"%s"}' "$pwd" | curl -fsS -H 'Content-Type: application/json' --data-binary @- "$base/api/v1/auth/login" | grep 'csrfToken' >/dev/null
echo '容器启动、初始化、重启后登录通过'
