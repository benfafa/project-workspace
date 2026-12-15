import {readFile,stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';

export const file=process.env.WORKSPACE_MCP_SESSION||join(homedir(),'.project-workspace-mcp','session.json');

export function origin(value){
  const url=new URL(value);
  if(url.username||url.password||url.pathname!=='/'||url.search||url.hash||
    !(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','localhost','[::1]'].includes(url.hostname))){
    throw Error('请指定 HTTPS 服务根地址或本机 HTTP 地址');
  }
  return url.origin;
}
export async function load(){
  try{
    const info=await stat(file);
    if(process.platform!=='win32'&&((info.mode&0o077)||info.uid!==process.getuid()))throw Error('权限错误');
    const session=JSON.parse(await readFile(file,'utf8'));
    origin(session.url);
    return session;
  }catch{throw Error('请先执行 node mcp/auth.mjs login 并确保会话文件仅当前用户可读');}
}
export async function request(session,path,method='GET',body){
  let res;
  try{
    res=await fetch(origin(session.url)+'/api/v1'+path,{
      method,redirect:'error',signal:AbortSignal.timeout(15000),
      headers:{accept:'application/json',...(session.token?{authorization:'Bearer '+session.token}:{}),...(session.cookie?{cookie:session.cookie,'x-csrf-token':session.csrf}:{}),
        ...(body?{'content-type':'application/json'}:{})},
      body:body?JSON.stringify(body):undefined
    });
  }catch{throw Error('工作台连接失败。写操作结果可能未知，请先查询记录，勿自动重试。');}
  if(res.ok&&path.endsWith('/download')){
    if(Number(res.headers.get('content-length'))>524288)throw Error('文本超过 512 KiB');
    const bytes=await res.arrayBuffer();
    if(bytes.byteLength>524288)throw Error('文本超过 512 KiB');
    const data=new TextDecoder('utf-8',{fatal:true}).decode(bytes);
    if(data.includes('\0'))throw Error('不支持二进制文件');
    return {data};
  }
  const result=await res.json().catch(()=>null);
  if(!res.ok||!result||result.code!==200){
    if(res.status===401&&(session.cookie||session.token))throw Error('会话已失效，请在本机重新登录并重启 MCP');
    throw Error('HTTP '+res.status+' '+(result?.message||'工作台响应异常'));
  }
  return {data:result.data,cookie:res.headers.get('set-cookie')?.split(';')[0]};
}
