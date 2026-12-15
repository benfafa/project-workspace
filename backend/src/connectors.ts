import { createHash, createHmac, randomBytes } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import { issueSession } from './identity.js';
import { sendNotification } from './notifications.js';

type DB = Pool|PoolClient;
type Body = Record<string,unknown>;
const root='/api/v1/connectors';
const oauth='/api/v1/auth/wecom';
const channels=['ai','embedding','feed','wecom','webhook','automation','wecom-login'] as const;
type Channel=typeof channels[number];
const events:Record<string,string>={
  'project.create':'创建项目','project.update':'更新项目','project.archive':'归档项目',
  'task.create':'创建任务','task.status_changed':'任务状态变化','task.update':'编辑任务',
  'affair.create':'创建事务','affair.convert':'事务转任务','requirement.create':'新增需求',
  'requirement.status':'需求状态变化','approval.create':'申请审批','approval.approved':'审批通过',
  'approval.rejected':'审批驳回','timesheet.submit':'提交工时','weekly_report.submit':'提交周报','tenders.create':'创建标书'
};
const taskStatuses=['pending','in_progress','submitted','reviewing','completed'];
const filterValues:Record<string,string[]>={
  'task.status_changed':taskStatuses,'task.create':taskStatuses,'task.update':taskStatuses,
  'affair.create':['todo','progress','done'],
  'requirement.status':['draft','reviewing','approved','rejected','implementing','completed','closed']
};
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
const param=(req:FastifyRequest)=>idOf(asObject(req.params).id);
function text(value:unknown,max=100) {
  if(typeof value!=='string'||!value.trim()||value.length>max||value.includes('\0'))fail(400,'内容为空、格式不正确或超出长度限制');
  return value.trim();
}
function flag(v:unknown) {
  if(typeof v!=='boolean')fail(400,'开关值无效');
  return v;
}
function channel(value:unknown):Channel {
  if(!channels.includes(value as Channel))fail(400,'集成类型无效');
  return value as Channel;
}
const manager=(a:Actor)=>a.actions.includes('connector:manage')&&a.scope==='all';
function manage(a:Actor){
  if(!manager(a))fail(403,'需要全部数据范围和集成管理权限');
}
function use(a:Actor){if(!manager(a))requireAction(a,'connector:use');}
function verifyLoginManager(a:Actor){
  if(a.roleCode!=='admin')fail(403,'仅系统管理员可以管理企微登录');
}

// Only operator-controlled destinations. Requests never accept arbitrary URLs, headers or query parameters.
function env(key:string){return process.env['CONNECTOR_'+key]?.trim()||'';}
class DeliveryError extends Error {}
function endpoint(value:string) {
  let url:URL;
  try { url=new URL(value); } catch { throw new DeliveryError('服务地址未配置或格式无效'); }
  const mock=process.env.NODE_ENV!=='production'&&url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname);
  if((url.protocol!=='https:'&&!mock)||url.username||url.password||url.hash)throw new DeliveryError('服务地址必须使用 HTTPS 且不含用户凭据或片段');
  return url;
}
const needed:Record<Channel,string[]>={
  ai:['AI_URL','AI_MODEL'],embedding:['EMBEDDING_URL','EMBEDDING_MODEL'],
  feed:['FEED_URL'],webhook:['WEBHOOK_URL','WEBHOOK_SECRET'],wecom:['WECOM_URL'],automation:[],
  'wecom-login':['WECOM_CORP_ID','WECOM_AGENT_ID','WECOM_SECRET','WECOM_AUTHORIZE_URL','WECOM_TOKEN_URL','WECOM_USER_URL']
};
function missing(k:Channel) {
  const fields=needed[k].filter(field=>{
    try { if(field.endsWith('_URL'))endpoint(env(field)); return !env(field); } catch { return true; }
  }).map(field=>'CONNECTOR_'+field);
  if(k==='wecom-login'){
    try {endpoint(process.env.APP_ORIGIN||'');} catch {fields.push('APP_ORIGIN');}
  }
  return fields;
}
async function active(db:DB,k:Channel) {
  return !missing(k).length && !!(await db.query('SELECT 1 FROM connector_settings WHERE channel=$1 AND enabled',[k])).rowCount;
}
function rejectMissing(k:Channel){if(missing(k).length)fail(409,'请在服务端配置 '+missing(k).join('、'));}
async function request(url:URL,body?:string,headers:Record<string,string>={},parse=true) {
  const signal=AbortSignal.timeout(8000);
  const response=await fetch(url,{method:body===undefined?'GET':'POST',body,redirect:'error',signal,
    headers:{Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'}),...headers}});
  const reader=response.body?.getReader();
  try {
    if(!response.ok)throw new DeliveryError('服务返回 HTTP '+response.status);
    if(!parse)return null;
    const chunks:Uint8Array[]=[];
    let length=0;
    while(reader){
      const next=await reader.read();
      if(next.done)break;
      length+=next.value.length;
      if(length>512*1024)throw new DeliveryError('服务响应超过 512 KiB');
      chunks.push(next.value);
    }
    try {return JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {throw new DeliveryError('服务返回了无效的 JSON');}
  } finally { await reader?.cancel().catch(()=>{}); }
}
function bearer(key:string):Record<string,string>{
  const value=env(key+'_TOKEN');
  return value?{Authorization:'Bearer '+value}:{};
}
function excerpt(v:unknown,limit:number) {
  return typeof v==='string'?v.replaceAll('\0','').trim().slice(0,limit):'';
}
type Article={key:string,title:string,summary:string,published:string};
function articles(data:unknown,url:URL):Article[] {
  const rows=Array.isArray(data)?data:asObject(data).items;
  if(!Array.isArray(rows))throw new DeliveryError('需要 JSON 数组或含 items 数组的信息源');
  const values=new Map<string,Article>();
  for(const row of rows.slice(0,100)){
    const title=excerpt(row?.title,300);
    if(!title)continue;
    const published=excerpt(row.date_published??row.published,64);
    const id=excerpt(row.id??row.url,2000)||title+' '+published;
    const key=sha(url.origin+url.pathname+'\n'+id);
    values.set(key,{key,title,summary:excerpt(row.summary??row.content_text??row.description,3000),published});
  }
  if(rows.length&&!values.size)throw new DeliveryError('未识别到含 title 的信息条目');
  return [...values.values()];
}

interface Job {
  id:string;
  channel:Channel;
  attempts:number;
  remaining:number;
  requested_by:string;
  conversation_id:string|null;
  payload:{text?:string,event?:string,target?:string,status?:string};
  rule_id:string|null;
  event_id:string|null;
  recipient_id:string|null;
}
type Delivery={result:Body,articles?:Article[],notice?:string};
function message(job:Job){
  const {event,target,status,text}=job.payload;
  return event?[events[event],target,status].filter(Boolean).join(' · '):text||'';
}
async function deliver(pool:Pool,job:Job):Promise<Delivery> {
  const k=job.channel;
  if(missing(k).length)throw new DeliveryError('服务端配置不完整');
  if(k==='automation')return {notice:message(job),result:{message:'站内通知已发送'}};
  const key=k.toUpperCase();
  const url=endpoint(env(key+'_URL'));
  if(k==='feed'){
    const items=articles(await request(url,undefined,bearer(key)),url);
    return {articles:items,result:{count:items.length}};
  }
  if(k==='wecom'){
    const response=await request(url,JSON.stringify({msgtype:'text',text:{content:message(job)}}));
    if(response?.errcode!==0)throw new DeliveryError('企微拒绝了通知');
    return {result:{message:'已发送'}};
  }
  if(k==='webhook'){
    const body=JSON.stringify({id:job.id,eventId:job.event_id,...job.payload});
    const signature=createHmac('sha256',env('WEBHOOK_SECRET')).update(body).digest('hex');
    await request(url,body,{'Idempotency-Key':job.id,'X-Workspace-Signature':'sha256='+signature},false);
    return {result:{message:'已投递'}};
  }
  const model=env(key+'_MODEL');
  const headers={...bearer(key),'Idempotency-Key':job.id};
  if(k==='embedding'){
    const data=await request(url,JSON.stringify({model,input:job.payload.text}),headers);
    const vector=data?.data?.[0]?.embedding;
    if(!Array.isArray(vector)||!vector.length||vector.length>8192||!vector.every(Number.isFinite)){
      throw new DeliveryError('向量格式不正确或超过 8192 维');
    }
    return {result:{model,dimensions:vector.length,vector}};
  }
  const previous=await pool.query(`SELECT payload->>'text' AS question,result->>'answer' AS answer FROM connector_jobs
    WHERE conversation_id=$1 AND requested_by=$2 AND status='succeeded' ORDER BY created_at DESC LIMIT 5`,
    [job.conversation_id,job.requested_by]);
  const messages=previous.rows.reverse().flatMap(row=>[
    {role:'user',content:row.question},{role:'assistant',content:row.answer.slice(0,4000)}
  ]);
  messages.push({role:'user',content:job.payload.text});
  const data=await request(url,JSON.stringify({model,messages,stream:false}),headers);
  const answer=excerpt(data?.choices?.[0]?.message?.content,32000);
  if(!answer)throw new DeliveryError('模型没有返回有效文本');
  return {result:{model,answer}};
}

// Claim a short lease in a transaction. No lock or connection is held during an HTTP request.
async function claim(db:PoolClient):Promise<Job|undefined>{
  const {rows:[row]}=await db.query<Job>(`SELECT j.*,r.recipient_id FROM connector_jobs j
    LEFT JOIN connector_rules r ON r.id=j.rule_id
    WHERE j.status IN ('pending','running') AND j.due_at<=now()
    ORDER BY j.due_at,j.id LIMIT 1 FOR UPDATE OF j SKIP LOCKED`);
  if(!row)return;
  await db.query(`UPDATE connector_attempts SET finished_at=now(),error='执行租约已过期'
    WHERE job_id=$1 AND finished_at IS NULL`,[row.id]);
  const allowed=await db.query(`SELECT 1 FROM accounts a JOIN members m ON m.id=a.member_id
      JOIN account_roles ar ON ar.account_id=a.id JOIN roles rr ON rr.code=ar.role_code
      JOIN role_permissions rp ON rp.role_code=rr.code
      JOIN connector_settings c ON c.channel=$2
    WHERE a.id=$1 AND a.enabled AND m.status='active' AND c.enabled
      AND ((rp.permission_key='connector:manage' AND rr.data_scope='all')
            OR (rp.permission_key='connector:use' AND $2 IN ('ai','embedding')))
      AND ($3::uuid IS NULL OR EXISTS(SELECT FROM connector_rules r JOIN connector_settings s ON s.channel='automation'
        WHERE r.id=$3 AND r.enabled AND s.enabled))`,[row.requested_by,row.channel,row.rule_id]);
  if(!allowed.rowCount||row.remaining<=0) {
    await db.query(`UPDATE connector_jobs SET status=$2,finished_at=now(),last_error=$3 WHERE id=$1`,
      [row.id,allowed.rowCount?'failed':'cancelled',allowed.rowCount?'执行租约已过期':'功能停用或授权已撤回']);
    return;
  }
  row.attempts++;
  row.remaining--;
  await db.query(`UPDATE connector_jobs SET status='running',attempts=$2,remaining=$3,
    due_at=now()+interval '45 seconds' WHERE id=$1`,[row.id,row.attempts,row.remaining]);
  await db.query('INSERT INTO connector_attempts(job_id,attempt) VALUES($1,$2)',[row.id,row.attempts]);
  return row;
}

async function finish(db:PoolClient,job:Job,delivery?:Delivery,error?:string){
  const args=[job.id,job.attempts];
  const lease=await db.query("SELECT 1 FROM connector_jobs WHERE id=$1 AND attempts=$2 AND status='running' FOR UPDATE",args);
  if(!lease.rowCount)return;
  if(delivery?.notice){
    const recipient=await db.query("SELECT 1 FROM members WHERE id=$1 AND status='active' FOR SHARE",[job.recipient_id]);
    if(!recipient.rowCount)throw new DeliveryError('通知接收人已离职');
    const notice=await sendNotification(db,{recipientId:job.recipient_id!,category:'system',
      title:events[job.payload.event!],content:delivery.notice,targetType:'connector',targetId:job.id});
    delivery.result.notificationId=notice;
  }
  for(const item of delivery?.articles||[]){
    await db.query(`INSERT INTO connector_articles(source_key,title,summary,published,job_id)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT(source_key) DO UPDATE SET
      title=excluded.title,summary=excluded.summary,published=excluded.published,job_id=excluded.job_id,updated_at=now()`,
      [item.key,item.title,item.summary,item.published,job.id]);
  }
  const status=error?(job.remaining>0?'pending':'failed'):'succeeded';
  await db.query('UPDATE connector_attempts SET finished_at=now(),error=$3 WHERE job_id=$1 AND attempt=$2',[...args,error||null]);
  await db.query(`UPDATE connector_jobs SET status=$2,result=$3,last_error=$4,
    due_at=now()+make_interval(secs=>$5),finished_at=CASE WHEN $2='pending' THEN null ELSE now() END WHERE id=$1`,
    [job.id,status,delivery?.result||null,error||null,job.remaining===2?10:60]);
}

export async function runConnectorJob(pool:Pool) {
  const job=await tx(pool,claim);
  if(!job)return false;
  try {
    const delivered=await deliver(pool,job);
    await tx(pool,db=>finish(db,job,delivered));
  }catch(e){
    const message=e instanceof DeliveryError?e.message:e instanceof Error&&e.name==='TimeoutError'?'连接超时':'服务不可用或响应不符合要求';
    await tx(pool,db=>finish(db,job,undefined,message));
  }
  return true;
}

function registerWecom(app:FastifyInstance,pool:Pool) {
  const browserCookie='connector_oauth';
  const stateCookie=(nonce:string)=>browserCookie+'='+nonce+'; HttpOnly; SameSite=Lax; Path='+oauth+
    '; Max-Age='+(nonce?300:0)+(process.env.APP_ORIGIN?.startsWith('https:')?'; Secure':'');
  app.get(oauth+'/status',async()=>ok({enabled:await active(pool,'wecom-login')}));
  app.get(oauth+'/start',async(req,reply)=>{
    if(!await active(pool,'wecom-login'))fail(404,'企微登录未启用');
    const state=randomBytes(28).toString('hex'),nonce=randomBytes(32).toString('hex');
    await pool.query('DELETE FROM connector_oauth_states WHERE expires_at<=now()');
    await pool.query('INSERT INTO connector_oauth_states(state_hash,browser_hash) VALUES ($1,$2)',[sha(state),sha(nonce)]);
    const login=endpoint(env('WECOM_AUTHORIZE_URL'));
    const callback=endpoint(process.env.APP_ORIGIN!).origin+oauth+'/callback';
    const params={appid:env('WECOM_CORP_ID'),agentid:env('WECOM_AGENT_ID'),redirect_uri:callback,
      response_type:'code',scope:'snsapi_base',state};
    for(const [key,value] of Object.entries(params))login.searchParams.set(key,value);
    login.hash='wechat_redirect';
    return reply.header('set-cookie',stateCookie(nonce)).redirect(login.href);
  });
  app.get(oauth+'/callback',async(req,reply)=>{
    if(!await active(pool,'wecom-login'))fail(404,'企微登录未启用');
    const nonce=req.headers.cookie?.split(';').map(v=>v.trim()).find(v=>v.startsWith(browserCookie+'='))?.slice(browserCookie.length+1);
    const {state,code}=asObject(req.query);
    if(!nonce||typeof state!=='string'||!/^[a-f0-9]{56}$/.test(state)||typeof code!=='string'||!code||code.length>512)fail(400,'请重新发起企微登录');
    const check=await pool.query('DELETE FROM connector_oauth_states WHERE state_hash=$1 AND browser_hash=$2 AND expires_at>now()',[sha(state),sha(nonce)]);
    if(!check.rowCount)fail(403,'授权请求无效或已过期');
    reply.header('set-cookie',stateCookie(''));
    const corp=env('WECOM_CORP_ID');
    let userId:string;
    try {
      const tokenUrl=endpoint(env('WECOM_TOKEN_URL'));
      tokenUrl.searchParams.set('corpid',corp);
      tokenUrl.searchParams.set('corpsecret',env('WECOM_SECRET'));
      const token=await request(tokenUrl);
      if((token?.errcode??0)!==0||!token?.access_token)throw new DeliveryError();
      const userUrl=endpoint(env('WECOM_USER_URL'));
      userUrl.searchParams.set('access_token',token.access_token);
      userUrl.searchParams.set('code',code);
      const user=await request(userUrl);
      if((user?.errcode??0)!==0||(user?.corpid&&user.corpid!==corp))throw new DeliveryError();
      userId=text(user?.userid??user?.UserId,128);
    }catch{
      await audit(pool,null,'auth.wecom.failed','wecom');
      fail(401,'企业身份验证失败，请使用账号密码登录');
    }
    const authenticated=await tx(pool,async db=>{
      const account=await db.query(`SELECT a.id FROM connector_wecom_bindings b JOIN accounts a ON a.id=b.account_id
        JOIN members m ON m.id=a.member_id JOIN connector_settings s ON s.channel='wecom-login'
        WHERE b.corp_id=$1 AND b.user_id=$2 AND a.enabled AND m.status='active' AND s.enabled FOR UPDATE OF a,b`,[corp,userId]);
      if(!account.rowCount)return null;
      return issueSession(db,req,account.rows[0].id,'wecom');
    });
    if(!authenticated){
      await audit(pool,null,'auth.wecom.failed','unbound');
      fail(403,'请联系管理员核对账号绑定及启用状态');
    }
    const route=authenticated.actor.menus.includes('dashboard')?'dashboard':authenticated.actor.menus[0]||'dashboard';
    return reply.header('set-cookie',authenticated.cookie).redirect('/#/'+route);
  });

  app.get(root+'/bindings',async req=>{
    verifyLoginManager(req.actor);
    const result=await pool.query(`SELECT a.id,a.username,m.name,b.user_id AS "userId" FROM accounts a
      JOIN members m ON m.id=a.member_id LEFT JOIN connector_wecom_bindings b ON b.account_id=a.id
      WHERE m.status='active' OR b.account_id IS NOT NULL ORDER BY m.name`);
    return ok(result.rows);
  });
  app.put(root+'/bindings/:id',async req=>{
    verifyLoginManager(req.actor);
    const account=param(req);
    const raw=asObject(req.body).userId;
    const userId=raw===null?null:text(raw,128);
    if(userId)rejectMissing('wecom-login');
    await tx(pool,async db=>{
      const current=await db.query(`SELECT a.enabled,m.status FROM accounts a JOIN members m ON m.id=a.member_id
        WHERE a.id=$1 FOR UPDATE OF a`,[account]);
      if(!current.rowCount)fail(404,'未找到账号');
      if(userId&&(!current.rows[0].enabled||current.rows[0].status!=='active'))fail(409,'仅能绑定在职且启用的账号');
      const previous=await db.query('DELETE FROM connector_wecom_bindings WHERE account_id=$1',[account]);
      if(previous.rowCount)await db.query('DELETE FROM sessions WHERE account_id=$1',[account]);
      if(userId)await db.query('INSERT INTO connector_wecom_bindings(account_id,corp_id,user_id) VALUES ($1,$2,$3)',
        [account,env('WECOM_CORP_ID'),userId]);
      await audit(db,req.actor,userId?'connector.bind':'connector.unbind',account);
    });
    return ok(null);
  });
}

function registerSettings(app:FastifyInstance,pool:Pool){
  app.get(root,async req=>{
    use(req.actor);
    const privileged=manager(req.actor);
    const result=await pool.query('SELECT channel,label,enabled,version FROM connector_settings ORDER BY channel');
    const settings=result.rows.filter(row=>privileged||['ai','embedding','feed'].includes(row.channel)).map(row=>{
      const k=channel(row.channel),missingKeys=missing(k);
      return {...row,configured:!missingKeys.length,...(privileged?{missing:missingKeys}:{}),
        model:['ai','embedding'].includes(k)?env(k.toUpperCase()+'_MODEL'):undefined};
    });
    return ok({settings,events:privileged?events:{},manage:privileged});
  });
  app.put(root+'/settings/:channel',async req=>{
    manage(req.actor);
    const k=channel(asObject(req.params).channel);
    if(k==='wecom-login')verifyLoginManager(req.actor);
    const body=asObject(req.body);
    const enabled=flag(body.enabled);
    if(enabled)rejectMissing(k);
    if(!Number.isInteger(body.version))fail(400,'需要当前版本');
    await tx(pool,async db=>{
      const result=await db.query(`UPDATE connector_settings SET enabled=$1,version=version+1,updated_at=now(),
        label=coalesce($2,label) WHERE channel=$3 AND version=$4`,
        [enabled,body.label==null?null:text(body.label,60),k,body.version]);
      if(!result.rowCount)fail(409,'设置已更新，请刷新后重试');
      if(!enabled){
        await db.query(`UPDATE connector_jobs SET status='cancelled',finished_at=now(),last_error='功能停用'
          WHERE status='pending' AND (channel=$1 OR ($1='automation' AND rule_id IS NOT NULL))`,[k]);
        if(k==='wecom-login')await db.query('DELETE FROM connector_oauth_states');
      }
      await audit(db,req.actor,'connector.setting',k,{enabled});
    });
    return ok(null);
  });
  app.get(root+'/rules',async req=>{
    manage(req.actor);
    const result=await pool.query(`SELECT r.id,r.name,r.event,r.status_filter AS "statusFilter",r.channel,r.enabled,
      m.name AS recipient FROM connector_rules r LEFT JOIN members m ON m.id=r.recipient_id ORDER BY r.created_at DESC`);
    return ok(result.rows);
  });
  app.post(root+'/rules',async req=>{
    manage(req.actor);
    const body=asObject(req.body);
    const event=text(body.event),name=text(body.name);
    if(!Object.hasOwn(events,event))fail(400,'不支持此触发事件');
    const k=channel(body.channel);
    if(!['wecom','automation','webhook'].includes(k))fail(400,'规则只允许站内通知、企微通知和 Webhook');
    const status=body.statusFilter?text(body.statusFilter,40):'';
    const recipient=k==='automation'?idOf(body.recipientId):null;
    if(status&&!filterValues[event]?.includes(status))fail(400,'该事件不支持此状态条件');
    const enabled=flag(body.enabled??false);
    const rule=await tx(pool,async db=>{
      if(recipient&&!(await db.query("SELECT FROM members WHERE id=$1 AND status='active'",[recipient])).rowCount)fail(400,'请选择在职成员');
      const {rows:[row]}=await db.query(`INSERT INTO connector_rules(name,event,status_filter,channel,recipient_id,enabled,created_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[name,event,status,k,recipient,enabled,req.actor.id]);
      await audit(db,req.actor,'connector.rule.create',row.id,{event,channel:k,enabled});
      return row;
    });
    return ok(rule);
  });
  app.patch(root+'/rules/:id',async req=>{
    manage(req.actor);
    const id=param(req);
    const enabled=flag(asObject(req.body).enabled);
    await tx(pool,async db=>{
      const row=await db.query('UPDATE connector_rules SET enabled=$1,created_by=$2 WHERE id=$3',[enabled,req.actor.id,id]);
      if(!row.rowCount)fail(404,'未找到规则');
      if(!enabled)await db.query(`UPDATE connector_jobs SET status='cancelled',finished_at=now(),last_error='规则停用'
        WHERE rule_id=$1 AND status='pending'`,[id]);
      await audit(db,req.actor,'connector.rule.update',id,{enabled});
    });
    return ok(null);
  });
}

const jobColumns=`j.id,j.channel,j.rule_id AS "ruleId",j.event_id AS "eventId",j.status,j.attempts,
  j.created_at AS "createdAt",j.finished_at AS "finishedAt",j.due_at AS "dueAt",j.last_error AS "lastError",
  j.conversation_id AS "conversationId"`;
const scoped="(j.requested_by=$1 OR ($2::boolean AND j.channel NOT IN ('ai','embedding')))";
async function enqueue(db:PoolClient,actor:Actor,body:Body){
  const k=channel(body.channel);
  if(!['ai','embedding','feed','wecom','webhook'].includes(k))fail(400,'该功能不支持手动执行');
  if(['ai','embedding'].includes(k))use(actor);else manage(actor);
  const key=text(body.idempotencyKey,100);
  if(!/^[a-zA-Z0-9_-]{8,100}$/.test(key))fail(400,'请输入有效的请求标识');
  const content=k==='feed'?null:text(body.text,k==='wecom'?600:8000);
  const requested=body.conversationId?idOf(body.conversationId):null;
  if(requested&&k!=='ai')fail(400,'仅对话可关联会话');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id+':'+k+':'+key]);
  const existing=await db.query(`SELECT ${jobColumns},j.payload FROM connector_jobs j
    WHERE j.channel=$1 AND j.requested_by=$2 AND j.idempotency_key=$3`,[k,actor.id,key]);
  if(existing.rowCount){
    const {payload,...row}=existing.rows[0];
    if(payload.text!==content||(requested&&row.conversationId!==requested))fail(409,'该请求标识已绑定其他内容');
    return row;
  }
  rejectMissing(k);
  if(!(await db.query('SELECT 1 FROM connector_settings WHERE channel=$1 AND enabled FOR SHARE',[k])).rowCount)fail(409,'功能未启用');
  let conversationId=requested;
  if(k==='ai'){
    if(conversationId){
      const valid=await db.query('UPDATE connector_conversations SET updated_at=now() WHERE id=$1 AND account_id=$2',[conversationId,actor.id]);
      if(!valid.rowCount)fail(404,'未找到会话');
    } else {
      const created=await db.query('INSERT INTO connector_conversations(account_id,title) VALUES ($1,$2) RETURNING id',
        [actor.id,content!.slice(0,60)]);
      conversationId=created.rows[0].id;
    }
  }
  const {rows:[job]}=await db.query(`INSERT INTO connector_jobs AS j(channel,requested_by,idempotency_key,payload,conversation_id)
    VALUES ($1,$2,$3,$4,$5) RETURNING ${jobColumns}`,[k,actor.id,key,{text:content},conversationId]);
  await audit(db,actor,'connector.enqueue',job.id,{channel:k});
  return job;
}

function registerJobs(app:FastifyInstance,pool:Pool){
  app.post(root+'/jobs',async req=>ok(await tx(pool,db=>enqueue(db,req.actor,asObject(req.body)))));
  app.get(root+'/jobs',async req=>{
    use(req.actor);
    const q=asObject(req.query),offset=Number(q.offset||0);
    if(!Number.isSafeInteger(offset)||offset<0)fail(400,'分页无效');
    const filter=q.channel?channel(q.channel):null;
    const rows=await pool.query(`SELECT ${jobColumns} FROM connector_jobs j WHERE ${scoped}
      AND ($3::text IS NULL OR j.channel=$3) ORDER BY j.created_at DESC,j.id DESC LIMIT 31 OFFSET $4`,
      [req.actor.id,manager(req.actor),filter,offset]);
    return ok(rows.rows);
  });
  app.get(root+'/jobs/:id',async req=>{
    use(req.actor);
    const id=param(req);
    const {rows:[job]}=await pool.query(`SELECT ${jobColumns},j.result,j.payload FROM connector_jobs j WHERE ${scoped} AND j.id=$3`,
      [req.actor.id,manager(req.actor),id]);
    if(!job)fail(404,'未找到记录');
    const history=await pool.query(`SELECT attempt,started_at AS "startedAt",finished_at AS "finishedAt",error
      FROM connector_attempts WHERE job_id=$1 ORDER BY attempt`,[id]);
    return ok({...job,history:history.rows});
  });
  app.post(root+'/jobs/:id/retry',async req=>{
    use(req.actor);
    const id=param(req);
    await tx(pool,async db=>{
      const {rows:[job]}=await db.query(`SELECT j.* FROM connector_jobs j WHERE ${scoped} AND j.id=$3 FOR UPDATE`,
        [req.actor.id,manager(req.actor),id]);
      if(!job)fail(404,'未找到记录');
      if(!['ai','embedding'].includes(job.channel))manage(req.actor);
      if(!['failed','cancelled'].includes(job.status))fail(409,'只有失败或已取消的作业可以重试');
      if(!await active(db,job.channel))fail(409,'请先启用功能并检查服务配置');
      if(job.rule_id&&(!await active(db,'automation')||
          !(await db.query('SELECT FROM connector_rules WHERE id=$1 AND enabled',[job.rule_id])).rowCount)){
        fail(409,'请先启用自动化及相应规则');
      }
      await db.query(`UPDATE connector_jobs SET status='pending',due_at=now(),finished_at=null,remaining=3,last_error=null WHERE id=$1`,[id]);
      await audit(db,req.actor,'connector.retry',id);
    });
    return ok(null);
  });

  app.get(root+'/conversations',async req=>{
    use(req.actor);
    const offset=Number(asObject(req.query).offset||0);
    if(!Number.isSafeInteger(offset)||offset<0)fail(400,'分页无效');
    const result=await pool.query(`SELECT id,title,updated_at AS "updatedAt" FROM connector_conversations
      WHERE account_id=$1 ORDER BY updated_at DESC LIMIT 31 OFFSET $2`,[req.actor.id,offset]);
    return ok(result.rows);
  });
  app.get(root+'/conversations/:id',async req=>{
    use(req.actor);
    const id=param(req);
    const {rows:[conversation]}=await pool.query('SELECT id,title FROM connector_conversations WHERE id=$1 AND account_id=$2',[id,req.actor.id]);
    if(!conversation)fail(404,'未找到会话');
    const rows=await pool.query(`SELECT ${jobColumns},payload->>'text' AS question,result->>'answer' AS answer
      FROM connector_jobs j WHERE j.conversation_id=$1 AND j.requested_by=$2 ORDER BY j.created_at DESC LIMIT 100`,[id,req.actor.id]);
    return ok({...conversation,turns:rows.rows.reverse()});
  });
  app.get(root+'/articles',async req=>{
    use(req.actor);
    if(!await active(pool,'feed'))fail(409,'信息源未启用');
    const row=await pool.query('SELECT terms FROM connector_interests WHERE account_id=$1',[req.actor.id]);
    const terms:string[]=row.rows[0]?.terms||[];
    const result=await pool.query(`SELECT id,title,summary,published,updated_at AS "updatedAt" FROM connector_articles
      WHERE cardinality($1::text[])=0 OR EXISTS(
        SELECT FROM unnest($1::text[]) AS t WHERE strpos(lower(title||' '||summary),lower(t))>0)
      ORDER BY updated_at DESC,id LIMIT 100`,[terms]);
    return ok({terms,items:result.rows});
  });
  app.put(root+'/interests',async req=>{
    use(req.actor);
    const {terms}=asObject(req.body);
    if(!Array.isArray(terms)||terms.length>20)fail(400,'最多设置 20 个关键词');
    await pool.query(`INSERT INTO connector_interests(account_id,terms) VALUES ($1,$2)
      ON CONFLICT(account_id) DO UPDATE SET terms=excluded.terms`,[req.actor.id,[...new Set(terms.map(v=>text(v,64)))]]);
    return ok(null);
  });
}

export async function registerConnectors(app:FastifyInstance,pool:Pool){
  registerSettings(app,pool);
  registerJobs(app,pool);
  registerWecom(app,pool);
  let timer:NodeJS.Timeout|undefined;
  let pending:Promise<void>|undefined;
  let stopped=false;
  async function tick(){
    try {
      for(let count=0;count<8&&!stopped;count++)if(!await runConnectorJob(pool))break;
    }catch {app.log.warn('集成队列暂时不可用，将自动重试');}
  }
  app.addHook('onListen',async()=>{
    timer=setInterval(()=>{
      if(!pending&&!stopped)pending=tick().finally(()=>{pending=undefined;});
    },1500);
    timer.unref();
  });
  app.addHook('onClose',async()=>{
    stopped=true;
    clearInterval(timer);
    await pending;
  });
}
