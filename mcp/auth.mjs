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
async function main(){
  const [command,address,username]=process.argv.slice(2);
  if(command==='logout'){
    const session=await load();
    try{await request(session,'/auth/logout','POST',{});}
    catch(e){if(!e.message.startsWith('会话已失效'))throw e;}
    await unlink(file);
    return;
  }
  if(command!=='login'||!address||!username)throw Error('用法 node mcp/auth.mjs login 服务根地址 登录名，或 node mcp/auth.mjs logout');
  const url=origin(address);
  const {data,cookie}=await request({url},'/auth/login','POST',{username,password:await password()});
  if(!cookie||!data.csrfToken)throw Error('登录失败，请先在网页完成首次改密');
  const session={url,cookie,csrf:data.csrfToken};
  try{
    await mkdir(dirname(file),{recursive:true,mode:0o700});
    await writeFile(file,JSON.stringify(session),{mode:0o600,flag:'wx'});
  }catch(e){
    await request(session,'/auth/logout','POST',{}).catch(()=>{});
    throw Error(e.code==='EEXIST'?'会话文件已存在，请先 logout 或指定其他 WORKSPACE_MCP_SESSION':'无法保存会话');
  }
  console.log('已连接',url,username,'，本机会话有效期最长 12 小时');
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
