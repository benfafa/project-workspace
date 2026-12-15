#!/usr/bin/env bash
# Smoke test a released image against a disposable, populated v0.2.0 database.
set -euo pipefail
cd "$(dirname "$0")/../.."
export POSTGRES_PASSWORD=$(openssl rand -hex 32)
export COOKIE_SECURE=0 WORKSPACE_PORT=0 APP_ORIGIN=''
project=upgrade-$(openssl rand -hex 5)
old=$(mktemp -d)
compose(){ docker compose -p "$project" -f deploy/standalone/compose.yaml -f deploy/standalone/image.yaml "$@"; }
cleanup(){
  compose down -v --remove-orphans
  docker image rm "$project:old" >/dev/null 2>&1 || true
  rm -rf "$old"
}
trap cleanup EXIT
git archive v0.2.0 | tar -xf - -C "$old"
docker build -t "$project:old" -f "$old/deploy/standalone/Dockerfile" "$old"
WORKSPACE_IMAGE="$project:old" compose up --no-build --pull never -d --wait
pass=$(openssl rand -hex 18)
printf '%s\n' "$pass" | WORKSPACE_IMAGE="$project:old" compose exec -T app node dist/cli.js admin operator 管理员
compose exec -T db psql -v ON_ERROR_STOP=1 -U workspace -d workspace <<'SQL'
INSERT INTO projects(code,name,manager_id,created_by) SELECT 'CHECK','升级样本',id,id FROM members LIMIT 1;
INSERT INTO personal_projects(account_id,project_id,favorite,visited_at) SELECT a.id,p.id,true,now() FROM accounts a CROSS JOIN projects p;
INSERT INTO tasks(title,project_id,assignee_id,created_by) SELECT '升级前任务',id,manager_id,manager_id FROM projects;
SQL
compose up --no-build --pull never -d --wait
export QA_PASSWORD=$pass
node --input-type=module - "http://$(compose port app 4273)" <<'JS'
import assert from 'node:assert/strict';
const api=process.argv[2]+'/api/v1';
const auth=await fetch(api+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'operator',password:process.env.QA_PASSWORD})});
assert.equal(auth.status,200);
const headers={cookie:auth.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await auth.json()).data.csrfToken,'content-type':'application/json'};
const get=async()=> (await (await fetch(api+'/projects',{headers})).json()).data[0];
const project=await get();
assert.equal(project.name,'升级样本');
assert.equal(project.favorite,true);
const response=await fetch(api+'/projects/'+project.id+'/favorite',{method:'PUT',headers,body:JSON.stringify({favorite:false})});
assert.equal(response.status,200);
assert.equal((await get()).favorite,false);
const tasks=await (await fetch(api+'/tasks',{headers})).json();
assert.equal(tasks.data[0].title,'升级前任务');
const issue=await fetch(api+'/mcp/tokens',{method:'POST',headers,body:JSON.stringify({scope:'read',projects:[project.id],tools:['list_tasks']})});
assert.equal(issue.status,200);
const bearer={authorization:'Bearer '+(await issue.json()).data.token};
assert.equal((await fetch(api+'/tasks',{headers:bearer})).status,200);
assert.equal((await fetch(api+'/projects',{headers:bearer})).status,403);
console.log('v0.2.0 升级后原账号、项目、任务、收藏及 MCP 限权读写通过');
JS
