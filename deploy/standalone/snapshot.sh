#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 3 && $2 =~ ^[a-z0-9][a-z0-9_-]*$ ]] || { echo 'usage: snapshot.sh backup|restore PROJECT DIRECTORY' >&2; exit 2; }
project=$2
dir=$3
compose(){ docker compose -p "$project" -f "$(dirname "${BASH_SOURCE[0]}")/compose.yaml" "$@"; }
case "$1" in
backup)
  [[ -n $(compose ps -q --status running app) ]] || { echo '应用必须正在运行' >&2; exit 1; }
  mkdir -- "$dir"
  trap 'compose start app' EXIT
  compose stop app
  compose exec -T db pg_dump -U workspace -Fc workspace > "$dir/database.dump"
  compose run --rm -T --no-deps app tar -C /app/uploads -cf - . > "$dir/uploads.tar"
  (cd "$dir" && shasum -a 256 database.dump uploads.tar > SHA256SUMS)
  ;;
restore)
  (cd "$dir" && shasum -a 256 -c SHA256SUMS && test "$(wc -l < SHA256SUMS)" -eq 2 && grep -Eq '^[a-f0-9]{64}  database.dump$' SHA256SUMS && grep -Eq '^[a-f0-9]{64}  uploads.tar$' SHA256SUMS)
  volumes=$(docker volume ls -q)
  containers=$(docker ps -aq --filter "label=com.docker.compose.project=$project")
  if [[ -n $containers ]] || grep -Fxq -e "${project}_database" -e "${project}_uploads" <<< "$volumes"; then
    echo '拒绝覆盖已有项目或数据卷' >&2; exit 1
  fi
  compose up -d --wait db
  compose exec -T db pg_restore -U workspace -d workspace --no-owner --single-transaction < "$dir/database.dump"
  compose build app
  compose run --rm -T --no-deps app tar -C /app/uploads -xf - < "$dir/uploads.tar"
  echo '恢复完毕，应用保持停止，请核对外部集成配置后启动'
  ;;
*) exit 2 ;;
esac
