import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {readFile} from 'node:fs/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {demo} from '../backend/test/demo.mjs';
import {origin} from './session.mjs';

test('MCP stdio · 隔离登录、只读、写入、权限和会话撤销',async t=>{
  assert.throws(()=>origin('http://example.org'));
  const env=await demo();
  t.after(env.close);
  const dir=fileURLToPath(new URL('.',import.meta.url));
  const vars={WORKSPACE_MCP_SESSION:join(env.dir,'session.json')};
  async function auth(...args){
    const child=spawn(process.execPath,[join(dir,'auth.mjs'),...args],{env:vars,stdio:['pipe','ignore','inherit']});
    child.stdin.end(args[0]==='login'?env.password:'');
    assert.equal((await once(child,'exit'))[0],0);
  }
  await auth('login',env.url,'partner');
  assert.ok(!(await readFile(vars.WORKSPACE_MCP_SESSION,'utf8')).includes(env.password));
  const connect=async flags=>{
    const client=new Client({name:'workspace-check',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[join(dir,'server.mjs'),...flags],env:vars}));
    t.after(()=>client.close());
    return client;
  };
  const ro=await connect([]);
  const readTools=(await ro.listTools()).tools;
  assert.equal(readTools.length,8);
  assert.ok(readTools.every(tool=>tool.annotations.readOnlyHint));
  const client=await connect(['--write']);
  assert.equal((await client.listTools()).tools.length,13);
  async function call(name,args={},error=false){
    const res=await client.callTool({name,arguments:args});
    assert.equal(!!res.isError,error,error?'应拒绝该操作':res.content[0].text.slice(0,100));
    return error?res.content[0].text:JSON.parse(res.content[0].text);
  }
  const me=await call('workspace_overview');
  assert.equal(me.name,'苏禾');
  const projectId=(await call('list_projects',{q:'星港'})).items[0].id;
  const members=await call('project_members',{projectId});
  assert.ok(members.some(m=>m.id===me.memberId));
  const other=(await call('list_tasks',{scope:'all',projectId})).items.find(t=>!t.canEdit);
  assert.match(await call('update_task',{taskId:other.id,version:other.version,progress:30},true),/403/);
  const title='MCP 联调验收';
  const taskId=(await call('create_task',{projectId,title})).id;
  const before=await call('get_task',{taskId});
  assert.equal(before.title,title);
  const patch={taskId,version:before.version,progress:45,status:'in_progress'};
  assert.equal((await call('update_task',patch)).progress,45);
  assert.match(await call('update_task',patch,true),/409/);
  await call('comment_task',{taskId,content:'联调完成'});
  assert.equal((await call('get_task',{taskId})).discussions[0].content,'联调完成');
  assert.equal((await call('search_workspace',{q:title})).total,1);
  assert.ok((await call('project_activity',{projectId})).events.some(e=>e.taskId===taskId));
  assert.ok((await call('create_affair',{title:'整理笔记',startDate:'2026-12-15'})).id);
  assert.equal((await call('draft_hours',{taskId,workDate:new Date().toISOString().slice(0,10),hours:1,description:'联调'})).status,'draft');
  await call('list_notifications');
  await auth('logout');
  assert.match(await call('workspace_overview',{},true),/会话已失效/);
});
