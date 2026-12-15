import {createServer} from 'node:http';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {origin,request} from './session.mjs';
import {workspaceServer} from './tools.mjs';

export function gateway(address,allowWrite=false){
  const url=origin(address);
  return createServer({requestTimeout:30000},async(req,res)=>{
    const end=status=>{res.writeHead(status);res.end();};
    res.setHeader('Cache-Control','no-store');
    if(req.url!=='/mcp')return end(404);
    if(req.headers.origin||!/^127\.0\.0\.1(:\d+)?$/.test(req.headers.host||''))return end(403);
    if(req.method!=='POST'){res.setHeader('Allow','POST');return end(405);}
    const token=req.headers.authorization?.match(/^Bearer (pw_[\w-]{43})$/)?.[1];
    const unauthorized=()=>{res.setHeader('WWW-Authenticate','Bearer');end(401);};
    if(!token)return unauthorized();
    const session={url,token};
    try{
      const {data}=await request(session,'/mcp/access');
      const transport=new StreamableHTTPServerTransport({sessionIdGenerator:undefined,enableJsonResponse:true});
      const server=workspaceServer(session,allowWrite&&data.scope==='write',data);
      res.once('close',()=>void server.close().catch(()=>{}));
      await server.connect(transport);
      await transport.handleRequest(req,res);
    }catch(e){
      if(res.headersSent)return res.end();
      if(e.message.includes('会话已失效'))return unauthorized();
      end(502);
    }
  });
}
