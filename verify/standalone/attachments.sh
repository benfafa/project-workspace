#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
export POSTGRES_PASSWORD=$(openssl rand -hex 32)
export WORKSPACE_PORT=0 COOKIE_SECURE=0 APP_ORIGIN=''
project=workspace-m3-$(openssl rand -hex 6)
compose(){ docker compose -f deploy/standalone/compose.yaml -p "$project" "$@"; }
trap 'compose down --volumes --remove-orphans' EXIT
compose up --build --wait --wait-timeout 120
export QA_PASSWORD=$(openssl rand -hex 16)
printf '%s\n' "$QA_PASSWORD" | compose exec -T app node dist/cli.js admin operator 管理员
check_document(){
  node --input-type=module - "http://$(compose port app 4273)" "$@" <<'JS'
import assert from 'node:assert/strict';

const [base,action]=process.argv.slice(2);
const api=base+'/api/v1';
const auth=await fetch(api+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'operator',password:process.env.QA_PASSWORD})});
const headers={cookie:auth.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await auth.json()).data.csrfToken};
let id=process.argv[4];
if(action==='upload'){
 const body=new FormData();
 body.set('visibility','personal');body.set('file',new Blob(['persist-1234']),'检查.txt');
 const res=await fetch(api+'/documents',{method:'POST',headers,body});
 assert.equal(res.status,200);
 id=(await res.json()).data.id;
}
const res=await fetch(api+'/documents/'+id+'/download',{headers});
assert.equal(res.status,200);
assert.equal(await res.text(),'persist-1234');
console.error(action,'附件字节一致');
if(action==='upload')console.log(id);
JS
}
id=$(check_document upload)
compose up -d --force-recreate --no-deps --wait app
check_document download "$id"
if [[ ${1:-} == --restore ]]; then
  source_project=$project
  tmp=$(mktemp -d)
  target=restore-$(openssl rand -hex 6)
  cleanup(){
    project=$source_project; compose down --volumes --remove-orphans
    project=$target; compose down --volumes --remove-orphans
    rm -rf "$tmp"
  }
  trap cleanup EXIT
  snapshot=deploy/standalone/snapshot.sh
  bash "$snapshot" backup "$project" "$tmp/snapshot"
  if bash "$snapshot" restore "$project" "$tmp/snapshot"; then exit 1; fi
  project=$target
  bash "$snapshot" restore "$project" "$tmp/snapshot"
  compose up -d --wait
  check_document download "$id"
  echo '新项目原账号登录及附件恢复通过'
fi
