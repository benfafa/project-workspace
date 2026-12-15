import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
import {load,request} from './session.mjs';
import {workspaceServer} from './tools.mjs';

const session=await load();
if(!session.token)throw Error('请使用 node mcp/auth.mjs issue 签发独立令牌');
const {data}=await request(session,'/mcp/access');
const write=process.argv.includes('--write')&&data.scope==='write';
await workspaceServer(session,write,data).connect(new StdioServerTransport());
