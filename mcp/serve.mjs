import {gateway} from './http.mjs';
const port=Number(process.env.MCP_PORT||4274);
const host=process.env.MCP_BIND_ALL==='1'?'0.0.0.0':'127.0.0.1';
const write=process.argv.includes('--write')||process.env.MCP_WRITE==='1';
gateway(process.env.WORKSPACE_URL,write).listen(port,host,()=>{
  console.log('MCP http://'+host+':'+port+'/mcp',write?'write':'read');
});
