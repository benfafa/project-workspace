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
import {gateway} from './http.mjs';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {origin,request} from './session.mjs';

test('MCP stdio · 隔离登录、只读、写入、权限和会话撤销',async t=>{
  assert.throws(()=>origin('http://example.org'));
  const env=await demo();
  t.after(env.close);
  const dir=fileURLToPath(new URL('.',import.meta.url));
  const vars={WORKSPACE_MCP_SESSION:join(env.dir,'session.json')};
  async function auth(...args){
    const child=spawn(process.execPath,[join(dir,'auth.mjs'),...args],{env:vars,stdio:['pipe','ignore','inherit']});
    child.stdin.end(args[0]==='issue'?env.password:'');
    assert.equal((await once(child,'exit'))[0],0);
  }
  await auth('issue',env.url,'partner','write');
  assert.ok(!(await readFile(vars.WORKSPACE_MCP_SESSION,'utf8')).includes(env.password));
  const connect=async flags=>{
    const client=new Client({name:'workspace-check',version:'1'});
    await client.connect(new StdioClientTransport({command:process.execPath,args:[join(dir,'server.mjs'),...flags],env:vars}));
    t.after(()=>client.close());
    return client;
  };
  const ro=await connect([]);
  const readTools=(await ro.listTools()).tools;
  assert.equal(readTools.length,12);
  assert.ok(readTools.every(tool=>tool.annotations.readOnlyHint));
  const client=await connect(['--write']);
  assert.equal((await client.listTools()).tools.length,22);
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
  const session=JSON.parse(await readFile(vars.WORKSPACE_MCP_SESSION,'utf8'));
  const tasks=['验收批量一','验收批量二'].map(title=>({title,projectId}));
  const preview=await call('preview_tasks',{tasks});
  const count=async()=> (await call('search_workspace',{q:'验收批量'})).total;
  assert.equal(await count(),0);
  await call('preview_tasks',{tasks:[tasks[0],{...tasks[1],projectId:crypto.randomUUID()}]},true);
  assert.equal(await count(),0);
  const confirm={previewId:preview.previewId,confirmed:true};
  assert.match(await call('confirm_tasks',confirm,true),/409/);
  await assert.rejects(request(session,'/mcp/approve','POST',{id:preview.previewId}),/403/);
  const human=await request({url:env.url},'/auth/login','POST',{username:'partner',password:env.password});
  const user={url:env.url,cookie:human.cookie,csrf:human.data.csrfToken};
  assert.equal((await request(user,'/mcp/pending')).data[0].id,preview.previewId);
  const edited=[{...tasks[0],title:'验收批量一（人工修订）'},tasks[1]];
  await request(user,'/mcp/approve','POST',{id:preview.previewId,tasks:edited});
  assert.equal((await call('confirm_tasks',confirm)).created.length,2);
  assert.match(await call('confirm_tasks',confirm,true),/409/);
  assert.equal(await count(),2);
  assert.equal((await call('search_workspace',{q:edited[0].title})).total,1);
  await request(user,'/mcp/settings','POST',{approval:'all'});
  const pending=await call('update_task',{taskId,version:(await call('get_task',{taskId})).version,progress:70});
  assert.equal(pending.pending,true);
  const execute={previewId:pending.previewId};
  assert.match(await call('confirm_write',execute,true),/409/);
  assert.equal((await call('get_task',{taskId})).progress,45);
  await request(user,'/mcp/approve','POST',{id:pending.previewId});
  await call('confirm_write',execute);
  assert.equal((await call('get_task',{taskId})).progress,70);
  assert.match(await call('confirm_write',execute,true),/409/);
  for(const [name,args] of [
    ['create_task',{projectId,title:'审批后创建'}],
    ['comment_task',{taskId,content:'审批后发表'}],
    ['create_affair',{title:'审批后录入',startDate:'2026-12-15'}],
    ['draft_hours',{taskId,workDate:new Date().toISOString().slice(0,10),hours:0.5,description:'审批后登记'}]
  ]){
    const proposal=await call(name,args);
    assert.equal(proposal.pending,true,name);
    const {previewId}=proposal;
    assert.match(await call('confirm_write',{previewId},true),/409/);
    await request(user,'/mcp/approve','POST',{id:previewId});
    const saved=await call('confirm_write',{previewId});
    assert.ok(saved.id,name);
    assert.match(await call('confirm_write',{previewId},true),/409/);
  }
  await request(user,'/mcp/settings','POST',{approval:'batch'});
  const {cookie,data}=await request({url:env.url},'/auth/login','POST',{username:'demo',password:env.password});
  const admin={url:env.url,cookie,csrf:data.csrfToken};
  const unassigned=(await request(admin,'/tasks','POST',{projectId,title:'待领取任务',assigneeId:null})).data;
  assert.ok((await call('list_tasks',{scope:'unassigned',projectId})).items.some(t=>t.id===unassigned.id));
  assert.equal((await call('task_development',{taskId})).marker,'PW-'+taskId);
  const report=await call('work_summary',{projectId,from:new Date().toISOString().slice(0,10)});
  assert.equal(report.items.find(t=>t.id===taskId).minutes,90);
  await request(user,'/mcp/settings','POST',{approval:'all'});
  for(const [name,args] of [
    ['claim_task',{taskId:unassigned.id,version:unassigned.version}],
    ['draft_weekly_report',{weekStart:'2026-12-14',summary:report.summary}]
  ]){
    const pending=await call(name,args);
    assert.equal(pending.pending,true);
    await request(user,'/mcp/approve','POST',{id:pending.previewId});
    const saved=await call('confirm_write',{previewId:pending.previewId});
    assert.equal(saved.status,name==='claim_task'?'in_progress':'draft');
  }
  await request(user,'/mcp/settings','POST',{approval:'batch'});
  const audit=(await request(admin,'/admin/audit?limit=200')).data;
  assert.ok(audit.some(e=>e.action==='task.create'&&e.detail.source==='mcp'&&e.detail.tokenId===session.id));
  const form=new FormData();
  form.append('file',new Blob(['交付日期为六月十五日']),'guide.md');
  form.append('projectId',projectId);
  const upload=await fetch(env.url+'/api/v1/documents',{method:'POST',headers:{cookie,'x-csrf-token':admin.csrf},body:form});
  assert.equal(upload.status,200);
  const doc=(await call('search_knowledge',{projectId,q:'六月十五日'})).items[0];
  assert.equal((await call('read_document',{projectId,documentId:doc.id})).text,'交付日期为六月十五日');
  const http=gateway(env.url,true);
  http.listen(0,'127.0.0.1');
  await once(http,'listening');
  t.after(()=>http.close());
  const address=new URL('http://127.0.0.1:'+http.address().port+'/mcp');
  assert.equal((await fetch(address,{method:'POST'})).status,401);
  const tools=['list_projects','create_task'];
  const original=vars.WORKSPACE_MCP_SESSION;
  vars.WORKSPACE_MCP_SESSION=join(env.dir,'limited.json');
  vars.WORKSPACE_MCP_PROJECTS=projectId;
  vars.WORKSPACE_MCP_TOOLS=tools.join(',');
  await auth('issue',env.url,'demo','write');
  const limited=JSON.parse(await readFile(vars.WORKSPACE_MCP_SESSION,'utf8'));
  vars.WORKSPACE_MCP_SESSION=original;
  delete vars.WORKSPACE_MCP_PROJECTS;
  delete vars.WORKSPACE_MCP_TOOLS;
  const restricted=new Client({name:'restricted',version:'1'});
  await restricted.connect(new StreamableHTTPClientTransport(address,{requestInit:{headers:{authorization:'Bearer '+limited.token}}}));
  t.after(()=>restricted.close());
  const visible=(await restricted.listTools()).tools.map(t=>t.name);
  assert.ok(tools.every(name=>visible.includes(name)));
  assert.ok(visible.every(name=>[...tools,'confirm_write'].includes(name)));
  const restrictedSession={url:env.url,...limited};
  const another=(await request(admin,'/projects')).data.find(p=>p.id!==projectId);
  assert.deepEqual((await request(restrictedSession,'/projects')).data.map(p=>p.id),[projectId]);
  await assert.rejects(request(restrictedSession,'/tasks?projectId='+projectId),/403/);
  await assert.rejects(request(restrictedSession,'/tasks','POST',{projectId:another.id,title:'范围外'}),/403/);
  await request(restrictedSession,'/tasks','POST',{projectId,title:'范围内'});
  const otherProject={url:env.url,...(await request(admin,'/mcp/tokens','POST',{scope:'write',projects:[another.id]})).data};
  for(const [path,method,body] of [
    ['/tasks/'+taskId,'GET'],['/tasks/'+taskId,'PATCH',{version:1,progress:30}],
    ['/tasks/'+taskId+'/discussions','POST',{content:'跨项目'}],
    ['/timesheet','POST',{taskId,workDate:'2026-12-15',hours:1,description:'跨项目'}],
    ['/affairs','POST',{title:'个人事务',startDate:'2026-12-15'}],
    ['/mcp/preview','POST',{tasks}],['/documents/'+doc.id+'/download','GET']
  ])await assert.rejects(request(otherProject,path,method,body),/403/,path);
  const history=(await request(admin,'/mcp/history?tokenId='+limited.id)).data.items;
  assert.ok(history.some(e=>e.action==='task.create'&&e.projectId===projectId));
  assert.ok(history.every(e=>e.tokenId===limited.id));
  const readonly=(await request(admin,'/mcp/tokens','POST',{})).data;
  const headers={authorization:'Bearer '+readonly.token};
  assert.equal((await fetch(address,{method:'POST',headers:{...headers,origin:'https://example.org'}})).status,403);
  const remote=new Client({name:'remote',version:'1'});
  await remote.connect(new StreamableHTTPClientTransport(address,{requestInit:{headers}}));
  t.after(()=>remote.close());
  assert.equal((await remote.listTools()).tools.length,12);
  assert.ok(!(await remote.callTool({name:'list_projects',arguments:{}})).isError);
  await assert.rejects(request({...readonly,url:env.url},'/tasks','POST',tasks[0]),/403/);
  await assert.rejects(request(session,'/mcp/tokens','POST',{}),/403/);
  await request(admin,'/mcp/revoke','POST',{id:readonly.id});
  assert.equal((await fetch(address,{method:'POST',headers})).status,401);
  await auth('logout');
  assert.match(await call('workspace_overview',{},true),/会话已失效/);
});
