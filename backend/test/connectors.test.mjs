import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {createHmac,randomUUID} from 'node:crypto';
import {setTimeout as sleep} from 'node:timers/promises';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';
import {runConnectorJob} from '../dist/connectors.js';

test('独立集成仅使用临时 PostgreSQL 和本机 HTTP 模拟服务',async t=>{
  for(const key of Object.keys(process.env))if(key.startsWith('CONNECTOR_'))delete process.env[key];
  process.env.NODE_ENV='test';
  process.env.COOKIE_SECURE='0';
  const pg=await cluster();
  const {pool}=pg;
  const requests=[];
  const secret=randomUUID();
  const password=randomUUID();
  let failure=false;
  const server=createServer(async(req,res)=>{
    const url=new URL(req.url,'http://127.0.0.1');
    let body='';
    for await(const chunk of req)body+=chunk;
    requests.push({path:url.pathname,headers:req.headers,body,query:url.searchParams});
    res.setHeader('Content-Type','application/json');
    const send=data=>res.end(JSON.stringify(data));
    if(url.pathname==='/webhook'){
      if(failure){
        res.writeHead(302,{Location:'/forbidden'});
        return res.end();
      }
      return send({ok:true});
    }
    if(url.pathname==='/feed')return send({items:[{title:'本地模拟',summary:'只用于验收',id:'article-one'}]});
    if(url.pathname==='/ai')return send({choices:[{message:{content:'测试回答'}}]});
    if(url.pathname==='/embedding')return send({data:[{embedding:[0.25,0.75]}]});
    if(url.pathname==='/wecom')return send({errcode:0});
    if(url.pathname==='/token')return send({access_token:secret,errcode:0});
    if(url.pathname==='/user')return send({userid:'test-wecom-user',errcode:0});
    res.writeHead(404);res.end();
  });
  let app;
  t.after(async()=>{
    await app?.close();
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
    await pg.close();
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const origin='http://127.0.0.1:'+server.address().port;
  process.env.APP_ORIGIN=origin;
  await migrate(pool);
  await createAdmin(pool,'service-test',password,'测试管理员');
  app=await createApp(pool);
  const call=async(auth,method,path,payload,expected=200)=>{
    const r=await app.inject({method,url:'/api/v1'+path,headers:auth||{},payload});
    assert.equal(r.statusCode,expected,path+' '+r.body.slice(0,150));
    assert.ok(!r.body.includes(secret),'响应中不应出现凭证');
    return r;
  };
  const login=async username=>{
    const r=await call(null,'POST','/auth/login',{username,password});
    return {cookie:r.headers['set-cookie'].split(';')[0],'x-csrf-token':r.json().data.csrfToken};
  };
  const admin=await login('service-test');
  const api=async(method,path,payload,status,who=admin)=>(await call(who,method,'/connectors'+path,payload,status)).json().data;
  const member=(await call(admin,'POST','/team/members',{name:'测试成员',username:'user-test',password})).json().data;
  const user=await login('user-test');
  const setting=async(channel,enabled=true)=>{
    const {version}= (await api('GET','')).settings.find(s=>s.channel===channel);
    await api('PUT','/settings/'+channel,{enabled,version});
  };
  const submit=(channel,text)=>api('POST','/jobs',{channel,text,idempotencyKey:randomUUID()});
  async function waitJob(id,wanted='succeeded'){
    for(let i=0;i<50;i++){
      await runConnectorJob(pool);
      const row=await api('GET','/jobs/'+id);
      if(row.status===wanted)return row;
      if(row.status==='failed')assert.fail(row.lastError);
      await sleep(20);
    }
    assert.fail('作业未进入 '+wanted);
  }

  await t.test('所有服务默认关闭、缺少配置和无权限均拒绝',async()=>{
    const settings=await api('GET','');
    assert.equal(settings.settings.length,7);
    assert.ok(settings.settings.every(s=>!s.enabled));
    await api('PUT','/settings/ai',{enabled:true,version:1},409);
    await api('GET','',undefined,403,user);
    await api('POST','/jobs',{channel:'wecom',text:'test',idempotencyKey:randomUUID()},409);
    await call(null,'GET','/auth/wecom/start',undefined,404);
    assert.equal(requests.length,0);
    Object.assign(process.env,{
      CONNECTOR_FEED_URL:origin+'/feed',CONNECTOR_FEED_TOKEN:secret,
      CONNECTOR_WEBHOOK_URL:origin+'/webhook',CONNECTOR_WEBHOOK_SECRET:secret,
      CONNECTOR_AI_URL:origin+'/ai',CONNECTOR_AI_MODEL:'local-chat',CONNECTOR_AI_TOKEN:secret,
      CONNECTOR_EMBEDDING_URL:origin+'/embedding',CONNECTOR_EMBEDDING_MODEL:'local-vector',
      CONNECTOR_WECOM_URL:origin+'/wecom',CONNECTOR_WECOM_CORP_ID:'test-corp',
      CONNECTOR_WECOM_AGENT_ID:'local-agent',CONNECTOR_WECOM_SECRET:secret,
      CONNECTOR_WECOM_AUTHORIZE_URL:origin+'/authorize',CONNECTOR_WECOM_TOKEN_URL:origin+'/token',
      CONNECTOR_WECOM_USER_URL:origin+'/user'
    });
    await api('POST','/jobs',{channel:'webhook',text:'test',idempotencyKey:randomUUID()},409);
    for(const item of settings.settings)await setting(item.channel);
    assert.equal(requests.length,0);
  });

  await t.test('并发请求与并发执行去重、会话隔离、模型上下文和向量',async()=>{
    const body={channel:'ai',text:'本机问题',idempotencyKey:randomUUID()};
    const [first,dup]=await Promise.all([api('POST','/jobs',body),api('POST','/jobs',body)]);
    assert.equal(first.id,dup.id);
    await api('POST','/jobs',{...body,text:'冲突'},409);
    await Promise.all([runConnectorJob(pool),runConnectorJob(pool)]);
    assert.equal((await waitJob(first.id)).result.answer,'测试回答');
    assert.equal(requests.filter(r=>r.path==='/ai').length,1);
    const second=await api('POST','/jobs',{channel:'ai',text:'继续提问',idempotencyKey:randomUUID(),conversationId:first.conversationId});
    await waitJob(second.id);
    assert.equal(JSON.parse(requests.at(-1).body).messages.length,3);
    assert.equal((await api('GET','/conversations/'+first.conversationId)).turns.length,2);
    await call(admin,'PATCH','/roles/member',{actions:['connector:use']});
    await api('GET','/conversations/'+first.conversationId,undefined,404,user);
    await api('GET','/jobs/'+first.id,undefined,404,user);
    await api('POST','/jobs',{channel:'webhook',text:'invalid',idempotencyKey:randomUUID()},403,user);
    const vector=await submit('embedding','向量');
    assert.deepEqual((await waitJob(vector.id)).result.vector,[0.25,0.75]);
  });

  await t.test('刷新来源幂等、个人关注词、群机器人消息',async()=>{
    for(let n=0;n<2;n++)await waitJob((await submit('feed')).id);
    assert.equal((await api('GET','/articles')).items.length,1);
    await api('PUT','/interests',{terms:['不匹配']});
    assert.equal((await api('GET','/articles')).items.length,0);
    assert.equal((await api('GET','/articles',undefined,200,user)).items.length,1);
    await waitJob((await submit('wecom','本地通知')).id);
    assert.equal(JSON.parse(requests.at(-1).body).text.content,'本地通知');
  });

  await t.test('禁止跳转、三次失败与手动重试、保留记录及签名',async()=>{
    failure=true;
    const item=await submit('webhook','不应转发给重定向目标');
    for(let i=0;i<3;i++){
      await pool.query("UPDATE connector_jobs SET due_at=now() WHERE id=$1 AND status='pending'",[item.id]);
      await runConnectorJob(pool);
    }
    const failed=await waitJob(item.id,'failed');
    assert.equal(failed.history.length,3);
    assert.ok(!requests.some(r=>r.path==='/forbidden'));
    failure=false;
    await api('POST','/jobs/'+item.id+'/retry',{});
    const success=await waitJob(item.id);
    assert.equal(success.history.length,4);
    const sent=requests.at(-1);
    assert.equal(sent.headers['idempotency-key'],item.id);
    assert.equal(sent.headers['x-workspace-signature'],'sha256='+createHmac('sha256',secret).update(sent.body).digest('hex'));
    await api('POST','/jobs/'+item.id+'/retry',{},409);
  });

  await t.test('真实审计事件与动作同事务入队、回滚不外发、停用取消作业',async()=>{
    await api('POST','/rules',{event:'auth.login',name:'不能发送账号事件',channel:'webhook'},400);
    const rule=await api('POST','/rules',{event:'project.create',name:'项目通知',channel:'automation',recipientId:member.id,enabled:true});
    await api('POST','/rules',{event:'project.create',name:'项目投递',channel:'webhook',enabled:true});
    const db=await pool.connect();
    try {
      await db.query('BEGIN');
      await db.query("INSERT INTO audit_events(action,target) VALUES ('project.create','rollback')");
      await db.query('ROLLBACK');
    } finally {db.release();}
    const project=(await call(admin,'POST','/projects',{name:'测试项目'})).json().data;
    const events=(await api('GET','/jobs')).filter(row=>row.ruleId);
    assert.equal(events.length,2);
    for(const job of events)await waitJob(job.id);
    assert.ok((await call(user,'GET','/notifications')).json().data.items.some(row=>row.content.includes(project.id)));
    const payload=JSON.parse(requests.at(-1).body);
    assert.equal(payload.target,project.id);
    assert.equal(payload.event,'project.create');
    assert.ok(!Object.hasOwn(payload,'detail'));
    await api('PATCH','/rules/'+rule.id,{enabled:false});
    await api('POST','/rules',{event:'task.status_changed',statusFilter:'invalid',name:'状态无效',channel:'webhook'},400);
    const taskRule=await api('POST','/rules',{event:'task.status_changed',statusFilter:'completed',name:'完成提醒',channel:'wecom',enabled:true});
    const task=(await call(admin,'POST','/tasks',{projectId:project.id,title:'任务状态筛选'})).json().data;
    const running=(await call(admin,'PUT','/tasks/'+task.id+'/status',{version:task.version,status:'in_progress'})).json().data;
    assert.equal((await api('GET','/jobs')).filter(row=>row.ruleId===taskRule.id).length,0);
    await call(admin,'PUT','/tasks/'+task.id+'/status',{version:running.version,status:'completed'});
    const job=(await api('GET','/jobs')).find(row=>row.ruleId===taskRule.id);
    assert.ok(job);
    await pool.query("UPDATE connector_jobs SET due_at=now()+interval '1 hour' WHERE id=$1",[job.id]);
    const before=requests.length;
    await setting('automation',false);
    assert.equal((await api('GET','/jobs/'+job.id)).status,'cancelled');
    await api('POST','/jobs/'+job.id+'/retry',{},409);
    await call(admin,'POST','/projects',{name:'停用测试'});
    assert.equal((await api('GET','/jobs')).filter(row=>row.ruleId).length,3);
    const pending=await submit('feed');
    await pool.query("UPDATE connector_jobs SET due_at=now()+interval '1 hour' WHERE id=$1",[pending.id]);
    await setting('feed',false);
    assert.equal((await api('GET','/jobs/'+pending.id)).status,'cancelled');
    await runConnectorJob(pool);
    assert.equal(requests.length,before);
  });

  await t.test('企微授权校验浏览器与一次性状态、绑定与解绑后会话失效',async()=>{
    assert.equal((await call(null,'GET','/auth/wecom/status')).json().data.enabled,true);
    await api('PUT','/bindings/'+member.accountId,{userId:'test-wecom-user'});
    const r=await call({host:'untrusted.invalid'},'GET','/auth/wecom/start',undefined,302);
    const url=new URL(r.headers.location);
    assert.equal(url.searchParams.get('redirect_uri'),origin+'/api/v1/auth/wecom/callback');
    const browser={cookie:r.headers['set-cookie'].split(';')[0]};
    const path='/auth/wecom/callback?code=test-code&state='+url.searchParams.get('state');
    await call(null,'GET',path,undefined,400);
    const response=await call(browser,'GET',path,undefined,302);
    await call(browser,'GET',path,undefined,403);
    const logged={cookie:response.headers['set-cookie'].find(v=>v.startsWith('workspace_session=')).split(';')[0]};
    assert.equal((await call(logged,'GET','/me')).json().data.user.id,member.accountId);
    await api('PUT','/bindings/'+member.accountId,{userId:null});
    await call(logged,'GET','/me',undefined,401);
    const history=await call(admin,'GET','/admin/audit');
    assert.ok(!history.body.includes('test-code'));
  });
});
