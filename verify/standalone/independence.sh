#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../.."
scan(){
  if grep -rEin "$@"; then
    echo '发现旧系统标记或前端固定外部地址，请核对' >&2
    exit 1
  else
    [[ $? == 1 ]] || exit 2
  fi
}
scan 'teampm|teamviewer|:4173|TEAMPM_' web backend/src backend/db/migrations scripts/local.mjs deploy/standalone
echo '独立入口静态检查通过'
node --input-type=module <<'JS'
import {readdirSync,readFileSync} from 'node:fs';
for(const name of readdirSync('web',{recursive:true})){
  if(!/\.(js|html|css|svg)$/i.test(name))continue;
  const source=readFileSync('web/'+name,'utf8').replaceAll(/xmlns=['"]http:\/\/www\.w3\.org\/2000\/svg['"]/g,'');
  if(/https?:\/\/|\/upstream\//i.test(source))throw Error('发现前端固定外部地址 '+name);
}
console.log('前端固定地址检查通过');
JS
