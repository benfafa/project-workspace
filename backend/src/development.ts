import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Pool,PoolClient} from 'pg';
import {asObject,audit,fail,idOf,ok,requireAction,tx,dateOf} from './platform.js';
import {accessArgs,canSeeProject,canSeeTask,checkManager,getProject} from './project-utils.js';
import {findTask} from './tasks.js';

type Entry={kind:string;ref:string;title:string;state:string;author:string;source:string};
function entries(event:string,data:Record<string,unknown>):Entry[]{
  if(event==='ping')return [];
  const sender=String(asObject(data.sender).login??'').slice(0,100);
  if(event==='push'){
    if(!Array.isArray(data.commits)||data.commits.length>2048)fail(400,'提交列表无效');
    return data.commits.map(raw=>{
      const c=asObject(raw),source=String(c.message??''),ref=String(c.id);
      if(!/^[0-9a-f]{40,64}$/i.test(ref))fail(400,'提交编号无效');
      return {kind:'commit',ref,title:source.split(/\r?\n/)[0],source,state:'pushed',author:String(asObject(c.author).username||sender)};
    });
  }
  if(!['pull_request','pull_request_review','issues'].includes(event))fail(400,'不支持该事件');
  const kind=event==='issues'?'issue':'pr';
  const item=asObject(kind==='issue'?data.issue:data.pull_request);
  const ref=String(item.number);
  if(!/^[1-9]\d{0,12}$/.test(ref))fail(400,'编号无效');
  const state=event==='pull_request_review'?String(asObject(data.review).state):
    item.merged?'merged':String(data.action||item.state);
  return [{kind,ref,title:String(item.title),source:[item.title,item.body].join('\n'),state,author:sender}];
}

async function receive(db:PoolClient,id:string,event:string,signature:string,body:Buffer){
  const {rows:[binding]}=await db.query(`SELECT b.* FROM github_bindings b JOIN projects p ON p.id=b.project_id
    WHERE b.id=$1 AND b.secret IS NOT NULL AND p.archived_at IS NULL`,[id]);
  if(!binding)fail(404,'未启用仓库');
  const digest=createHmac('sha256',binding.secret).update(body).digest('hex');
  if(!/^sha256=[a-f0-9]{64}$/.test(signature)||!timingSafeEqual(Buffer.from(signature),Buffer.from('sha256='+digest)))fail(401,'签名无效');
  let payload;
  try{payload=JSON.parse(body.toString());}catch{fail(400,'无效 JSON');}
  const data=asObject(payload);
  if(String(asObject(data.repository).full_name).toLowerCase()!==binding.repository)fail(403,'仓库不匹配');
  const touched=await db.query('UPDATE github_bindings SET last_received=now() WHERE id=$1 AND secret=$2',[id,binding.secret]);
  if(!touched.rowCount)fail(409,'绑定已取消');
  if(!(await db.query('INSERT INTO github_deliveries(binding_id,digest) VALUES($1,$2) ON CONFLICT DO NOTHING',[id,digest])).rowCount)
    return {duplicate:true,linked:0};
  let linked=0;
  for(const e of entries(event,data)){
    const ids=[...new Set(Array.from(e.source.matchAll(/\bPW-([a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})\b/gi),m=>m[1].toLowerCase()))];
    if(!ids.length&&e.kind==='commit')continue;
    if(ids.length>50)fail(400,'单条记录关联过多');
    const result=await db.query(`INSERT INTO development_events(binding_id,task_id,kind,ref,title,state,author)
      SELECT $1,t.id,$2,$3,$4,$5,$6 FROM tasks t WHERE t.project_id=$7 AND t.archived_at IS NULL
      AND (t.id=ANY($8::uuid[]) OR ($2<>'commit' AND EXISTS(
        SELECT 1 FROM development_events d WHERE d.binding_id=$1 AND d.kind=$2 AND d.ref=$3 AND d.task_id=t.id)))
      ON CONFLICT DO NOTHING`,[id,e.kind,e.ref,e.title.slice(0,300),e.state.slice(0,50),e.author.slice(0,100),binding.project_id,ids]);
    linked+=result.rowCount??0;
  }
  return {linked,duplicate:false};
}

export function registerDevelopment(app:FastifyInstance,pool:Pool){
  app.register(async hooks=>{
    hooks.removeContentTypeParser('application/json');
    hooks.addContentTypeParser('application/json',{parseAs:'buffer'},(_req,raw,done)=>done(null,raw));
    hooks.post('/hooks/github/:id',{bodyLimit:25*1024*1024},async req=>{
      if(!Buffer.isBuffer(req.body))fail(415,'请选择 application/json');
      const body=req.body;
      const id=idOf(asObject(req.params).id);
      return ok(await tx(pool,db=>receive(db,id,String(req.headers['x-github-event']),String(req.headers['x-hub-signature-256']),body)));
    });
  });
  const base='/api/v1/projects/:id/github';
  app.get(base,async req=>{
    const p=await getProject(pool,req.actor,idOf(asObject(req.params).id));
    checkManager(req.actor,p);
    return ok((await pool.query(`SELECT id,repository,last_received AS "lastReceived" FROM github_bindings
      WHERE project_id=$1 AND secret IS NOT NULL ORDER BY repository`,[p.id])).rows);
  });
  app.post(base,async req=>ok(await tx(pool,async db=>{
    const p=await getProject(db,req.actor,idOf(asObject(req.params).id),true);
    checkManager(req.actor,p);
    const repository=String(asObject(req.body).repository??'').trim().toLowerCase();
    if(!/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/.test(repository)||/\/\.{1,2}$/.test(repository))fail(400,'请填写 owner/repo');
    const secret=randomBytes(32).toString('hex');
    const {rows:[row]}=await db.query('INSERT INTO github_bindings(project_id,repository,secret) VALUES($1,$2,$3) RETURNING id',[p.id,repository,secret]);
    await audit(db,req.actor,'github.bind',row.id,{projectId:p.id,repository});
    return {...row,secret};
  })));
  app.delete(base+'/:binding',async req=>ok(await tx(pool,async db=>{
    const params=asObject(req.params);
    const p=await getProject(db,req.actor,idOf(params.id),true);
    checkManager(req.actor,p);
    const id=idOf(params.binding);
    if(!(await db.query('UPDATE github_bindings SET secret=NULL WHERE id=$1 AND project_id=$2 AND secret IS NOT NULL',[id,p.id])).rowCount)
      fail(404,'绑定不存在');
    await audit(db,req.actor,'github.unbind',id,{projectId:p.id});
    return {removed:true};
  })));
  app.get('/api/v1/tasks/:id/development',async req=>{
    const task=await findTask(pool,req.actor,idOf(asObject(req.params).id));
    const {rows}=await pool.query(`SELECT b.repository,e.kind,e.ref,e.title,e.state,e.author,e.created_at AS at
      FROM development_events e JOIN github_bindings b ON b.id=e.binding_id WHERE e.task_id=$1 ORDER BY e.id DESC LIMIT 100`,[task.id]);
    return ok({marker:'PW-'+task.id,events:rows.map(e=>({...e,url:'https://github.com/'+e.repository+'/'+({pr:'pull',issue:'issues',commit:'commit'} as Record<string,string>)[e.kind]+'/'+e.ref}))});
  });
  app.get('/api/v1/projects/:id/work-summary',async req=>{
    const actor=req.actor;
    requireAction(actor,'task:view');
    if(!actor.actions.includes('timesheet:view'))requireAction(actor,'timesheet:edit');
    const project=await getProject(pool,actor,idOf(asObject(req.params).id));
    const {from,to}=asObject(req.query);
    const start=dateOf(from),end=dateOf(to??from);
    if(end<start||Date.parse(end)-Date.parse(start)>6*86400000)fail(400,'仅支持连续 1 至 7 天');
    const {rows}=await pool.query(`SELECT t.id,t.title,t.status,t.progress,t.due,
      (SELECT count(*)::int FROM task_events e WHERE e.task_id=t.id AND e.actor_id=$1 AND e.created_at>=$5::date AND e.created_at<$6::date+1) AS actions,
      (SELECT coalesce(sum(w.minutes),0)::int FROM time_entries w WHERE w.task_id=t.id AND w.member_id=$1 AND w.status<>'rejected' AND w.work_date BETWEEN $5 AND $6) AS minutes,
      (SELECT count(*)::int FROM development_events e WHERE e.task_id=t.id AND e.created_at>=$5::date AND e.created_at<$6::date+1) AS "linkedEvents"
      FROM tasks t JOIN projects p ON p.id=t.project_id WHERE t.project_id=$4 AND ${canSeeProject} AND ${canSeeTask} AND
      (EXISTS(SELECT 1 FROM time_entries w WHERE w.task_id=t.id AND w.member_id=$1 AND w.work_date BETWEEN $5 AND $6 AND w.status<>'rejected') OR t.assignee_id=$1 OR EXISTS(SELECT 1 FROM task_events a WHERE a.task_id=t.id AND a.actor_id=$1 AND a.created_at>=$5::date AND a.created_at<$6::date+1))
      ORDER BY t.title`,[...accessArgs(actor),project.id,start,end]);
    const items=rows.filter(r=>r.actions||r.minutes||r.linkedEvents);
    const summary=items.map(r=>r.title+' · 当前进度 '+r.progress+'% · 本人操作 '+r.actions+' 次 · 本人工时 '+r.minutes+' 分钟 · 关联开发事件 '+r.linkedEvents+' 条').join('\n');
    return ok({project:project.name,from:start,to:end,items,summary});
  });
}
