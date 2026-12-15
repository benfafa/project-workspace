import {gateway} from './http.mjs';
const port=Number(process.env.MCP_PORT||4274);
gateway(process.env.WORKSPACE_URL,process.argv.includes('--write')).listen(port,'127.0.0.1',()=>{
  console.log('MCP http://127.0.0.1:'+port+'/mcp');
});
