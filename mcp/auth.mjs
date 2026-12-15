import {mkdir,writeFile,unlink} from 'node:fs/promises';
import {dirname} from 'node:path';
import {Writable} from 'node:stream';
import {createInterface} from 'node:readline/promises';
import {file,load,origin,request} from './session.mjs';

async function password(){
  if(!process.stdin.isTTY){
    let value='';
    for await(const chunk of process.stdin)value+=chunk;
    return value.replace(/\r?\n$/,'');
  }
  const rl=createInterface({input:process.stdin,output:new Writable({write(_b,_e,done){done();}}),terminal:true});
  try{process.stderr.write('工作台密码（不回显） ');return await rl.question('');}
  finally{rl.close();process.stderr.write('\n');}
}
function restrictions(){
  const out={};
  for(const [key,name] of [['projects','WORKSPACE_MCP_PROJECTS'],['tools','WORKSPACE_MCP_TOOLS']]){
    if(process.env[name]===undefined)continue;
    const values=process.env[name].split(',').map(value=>value.trim());
    if(values.includes(''))throw Error(name+' 必须为非空的逗号分隔列表');
    out[key]=[...new Set(values)];
  }
  return out;
}
async function main(){
  const [command,address,username]=process.argv.slice(2);
  if(command==='list'||command==='revoke'){
    const admin=await load();
    if(!admin.cookie)throw Error('请先使用 login 建立网页登录会话');
    console.log((await request(admin,command==='list'?'/mcp/tokens':'/mcp/revoke',command==='list'?'GET':'POST',command==='list'?undefined:{id:address})).data);
    return;
  }
  if(command==='logout'){
    const session=await load();
    try{await request(session,session.token?'/mcp/revoke-self':'/auth/logout','POST',{});}
    catch(e){if(!e.message.startsWith('会话已失效'))throw e;}
    await unlink(file);
    return;
  }
  if(!['login','issue'].includes(command)||!address||!username)throw Error('用法 node mcp/auth.mjs issue 服务根地址 登录名 [read|write] [天数]，或 login、list、revoke ID、 node mcp/auth.mjs logout');
  const url=origin(address);
  const {data,cookie}=await request({url},'/auth/login','POST',{username,password:await password()});
  if(!cookie||!data.csrfToken)throw Error('登录失败，请先在网页完成首次改密');
  let session={url,cookie,csrf:data.csrfToken};
  if(command==='issue'){
    const login=session;
    try{
      const limits=restrictions();
      const {data:issued}=await request(login,'/mcp/tokens','POST',{scope:process.argv[5]||'read',days:Number(process.argv[6]||30),...limits});
      session={url,...issued};
      if(limits.projects||limits.tools){
        try{
          const {data:effective}=await request(session,'/mcp/access');
          if(limits.projects&&(!Array.isArray(effective.projects)||!effective.projects.every(id=>limits.projects.includes(id))))throw Error('项目授权范围不符');
          if(limits.tools&&(!Array.isArray(effective.tools)||!effective.tools.every(name=>limits.tools.includes(name)||name==='confirm_write')))throw Error('工具授权范围不符');
        }catch(error){
          await request(session,'/mcp/revoke-self','POST',{}).catch(()=>{});
          throw error;
        }
      }
    }finally{await request(login,'/auth/logout','POST',{}).catch(()=>{});}
  }
  try{
    await mkdir(dirname(file),{recursive:true,mode:0o700});
    await writeFile(file,JSON.stringify(session),{mode:0o600,flag:'wx'});
  }catch(e){
    await request(session,session.token?'/mcp/revoke-self':'/auth/logout','POST',{}).catch(()=>{});
    throw Error(e.code==='EEXIST'?'会话文件已存在，请先 logout 或指定其他 WORKSPACE_MCP_SESSION':'无法保存会话');
  }
  if(session.token)return console.log('已保存 MCP 令牌',session.id,session.scope,session.expiresAt);
  console.log('已连接',url,username,'，本机会话有效期最长 12 小时');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
