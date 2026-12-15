import type {FastifyInstance} from 'fastify';
import type {Pool, PoolClient} from 'pg';
import {type Actor, asObject, audit, dateOf, fail, idOf, minutesOf, ok, requireAction, tx} from './platform.js';
import {
  type Body, type DB, accessArgs, activeMembers, canManage, canSeeProject, canSeeTask,
  checkManager, checkVersion, date, getProject, idsOf, option, readId, text
} from './project-utils.js';
import {saveProject} from './projects.js';
import {createTask} from './tasks.js';
import {listAffairs} from './affairs.js';

type Query=Record<string,string|undefined>;
const prefix='/api/v1/management';
const canCost=(actor:Actor)=>actor.scope!=='self' && actor.actions.includes('cost:view');
function authorize(actor:Actor,query:Query={}) {
  for(const action of ['management:view','project:view','task:view'])requireAction(actor,action);
  if(query.export)requireAction(actor,'management:export');
}
function costsAllowed(actor:Actor){
  authorize(actor);
  if(!canCost(actor))fail(403,'没有查看项目整体成本的权限');
}
function integer(n:unknown,low:number,high:number,label:string){
  if(typeof n!=='number'||!Number.isInteger(n)||n<low||n>high)fail(400,label+'超出范围');
  return n;
}
function currency(raw:unknown,rate=false) {
  const value=String(raw);
  if(!/^(0|[1-9]\d{0,11})(\.\d{1,2})?$/.test(value)||(!rate&&Number(value)===0)||
     (rate&&Number(value)>=100000000)||!['number','string'].includes(typeof raw))
    fail(400,'金额需以元为单位，最多两位小数，请检查数值');
  return value;
}
// Money stays decimal text on the wire. Convert only exact integer cents when adding project totals.
function sumMoney(parts:string[]) {
  const cents=parts.reduce((n,part)=>n+BigInt(part.replace('.','')),0n);
  const digits=(cents<0n?-cents:cents).toString().padStart(3,'0');
  return (cents<0n?'-':'')+digits.slice(0,-2)+'.'+digits.slice(-2);
}
const dayMs=86400000;
const offset=(day:string,n:number)=>dateOf(new Date(Date.parse(day)+n*dayMs).toISOString().slice(0,10));

// No business payload is cached. Callers validate access before every replay.
async function once(db:PoolClient,actor:Actor,operation:string,input:Body,insert:()=>Promise<string>) {
  const key=idOf(input.requestId,'请求标识');
  await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[actor.id+key]);
  const {rows:[{digest}]}=await db.query("SELECT encode(sha256(convert_to($1::jsonb::text,'UTF8')),'hex') AS digest",[input]);
  const existing=(await db.query('SELECT * FROM management_requests WHERE account_id=$1 AND request_id=$2',[actor.id,key])).rows[0];
  if(existing){
    if(existing.operation!==operation||existing.digest!==digest)fail(409,'相同请求标识不能用于不同内容');
    return existing.result_id as string;
  }
  const id=await insert();
  await db.query('INSERT INTO management_requests(account_id,request_id,operation,digest,result_id) VALUES($1,$2,$3,$4,$5)',
    [actor.id,key,operation,digest,id]);
  return id;
}

interface Delivery {
  id:string; name:string; manager:string; status:string; endDate:string|null; progress:number;
  tasks:number; completed:number; overdue:number; onTime:number; datedCompleted:number;
  estimatedMinutes:number; approvedMinutes:number; milestones:number; achieved:number; overdueMilestones:number;
}
async function delivery(db:DB,actor:Actor,projectId:string|null=null) {
  const {rows}=await db.query<Delivery>(`
    WITH visible AS (SELECT p.* FROM projects p WHERE ${canSeeProject} AND ($4::uuid IS NULL OR p.id=$4)),
    work AS (
      SELECT t.project_id,t.status,t.progress,t.estimated_minutes,coalesce(t.due,t.end_date) AS due,
        (SELECT max((e.created_at AT TIME ZONE 'Asia/Shanghai')::date) FROM task_events e
          WHERE e.task_id=t.id AND e.action IN ('task.create','task.status_changed')
            AND e.detail->>'status'='completed') AS completed_on,
        (SELECT sum(minutes) FROM time_entries e WHERE e.task_id=t.id AND e.status='approved'
          AND ($2<>'self' OR e.member_id=$1)) AS approved
      FROM visible p JOIN tasks t ON t.project_id=p.id WHERE ${canSeeTask}
    )
    SELECT p.id,p.name,m.name manager,p.status,p.end_date AS "endDate",
       coalesce(round(avg(w.progress)),0)::int progress,count(w.status)::int tasks,
       count(*) FILTER(WHERE w.status='completed')::int completed,
       count(*) FILTER(WHERE w.due<current_date AND w.status<>'completed')::int overdue,
       count(*) FILTER(WHERE w.status='completed' AND w.completed_on<=w.due)::int AS "onTime",
       count(*) FILTER(WHERE w.status='completed' AND w.completed_on IS NOT NULL AND w.due IS NOT NULL)::int AS "datedCompleted",
       coalesce(sum(w.estimated_minutes),0)::float8 AS "estimatedMinutes",
       coalesce(sum(w.approved),0)::float8 AS "approvedMinutes",
       (SELECT count(*)::int FROM milestones l WHERE l.project_id=p.id) milestones,
       (SELECT count(*)::int FROM milestones l WHERE l.project_id=p.id AND l.status='completed') achieved,
       (SELECT count(*)::int FROM milestones l WHERE l.project_id=p.id AND l.status<>'completed'
          AND l.end_date<current_date) AS "overdueMilestones"
    FROM visible p JOIN members m ON p.manager_id=m.id LEFT JOIN work w ON w.project_id=p.id
    GROUP BY p.id,p.name,p.status,p.end_date,m.name,p.created_at ORDER BY p.created_at DESC,p.id`,
    [...accessArgs(actor),projectId]);
  if(projectId&&!rows.length)fail(404,'项目不存在或无权访问');
  return rows;
}
function totals(rows:Delivery[]){
  const sum=(fn:(item:Delivery)=>number)=>rows.reduce((n,x)=>n+fn(x),0);
  return {projects:rows.length,completedProjects:rows.filter(r=>r.status==='completed').length,
    progress:rows.length?Math.round(sum(x=>x.progress)/rows.length):0,
    tasks:sum(x=>x.tasks),completed:sum(x=>x.completed),overdue:sum(x=>x.overdue),
    onTime:sum(x=>x.onTime),datedCompleted:sum(x=>x.datedCompleted),
    estimatedMinutes:sum(x=>x.estimatedMinutes),approvedMinutes:sum(x=>x.approvedMinutes),
    milestones:sum(x=>x.milestones),achieved:sum(x=>x.achieved),overdueMilestones:sum(x=>x.overdueMilestones)};
}

interface Assignment {
  id:string; kind:string; title:string; projectName:string; projectId:string|null;
  memberId:string|null; name:string; startDate:string|null; endDate:string|null; minutes:number;
}
async function resources(db:DB,actor:Actor,q:Query){
  const from=dateOf(q.from),to=dateOf(q.to);
  const projectId=readId(q.projectId);
  const capacityMinutes=minutesOf(Number(q.capacity??8),24);
  if(to<from||Date.parse(to)-Date.parse(from)>=62*dayMs||!capacityMinutes)fail(400,'请选择最多 62 天的区间及有效日容量');
  if(projectId)await getProject(db,actor,projectId);
  const {rows}=await db.query<Assignment>(`SELECT t.id,t.title,'task' kind,p.name AS "projectName",p.id AS "projectId",
      t.assignee_id AS "memberId",m.name,t.start_date AS "startDate",t.end_date AS "endDate",t.estimated_minutes AS minutes
    FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN members m ON m.id=t.assignee_id
    WHERE ${canSeeProject} AND ${canSeeTask} AND t.status<>'completed' AND ($4::uuid IS NULL OR p.id=$4)
      AND (coalesce(t.start_date,t.end_date) IS NULL OR
        (coalesce(t.start_date,t.end_date)<=$6::date AND coalesce(t.end_date,t.start_date)>=$5::date))
    ORDER BY t.id`,[...accessArgs(actor),projectId,from,to]);
  if(!projectId&&actor.actions.includes('affair:view')){
    for(const a of await listAffairs(db,actor)) {
      if(!a.convertedTaskId&&a.status!=='done'&&a.endDate>=from&&a.startDate<=to)
        rows.push({id:a.id,kind:'affair',title:a.title,projectName:'事务',projectId:null,memberId:a.assigneeId,
          name:a.assigneeName,startDate:a.startDate,endDate:a.endDate,minutes:Math.round(a.estimatedHours*60)});
    }
  }
  const days=new Map<string,{day:string;memberId:string;name:string;minutes:number;items:Assignment[]}>();
  const unscheduled:Assignment[]=[],unassigned:Assignment[]=[];
  for(const item of rows){
    const start=item.startDate||item.endDate,end=item.endDate||item.startDate;
    if(!start||!end){unscheduled.push(item);continue;}
    if(!item.memberId){unassigned.push(item);continue;}
    const span=(Date.parse(end)-Date.parse(start))/dayMs+1;
    const first=Math.max(0,(Date.parse(from)-Date.parse(start))/dayMs);
    const last=Math.min(span-1,(Date.parse(to)-Date.parse(start))/dayMs);
    // Split on the complete assignment, not the requested slice. Allocate leftover minutes to early days.
    for(let i=first;i<=last;i++){
      const day=offset(start,i),key=day+item.memberId;
      const cell=days.get(key)??{day,memberId:item.memberId,name:item.name,minutes:0,items:[]};
      const minutes=Math.floor(item.minutes/span)+(i<item.minutes%span?1:0);
      cell.minutes+=minutes;
      cell.items.push({...item,minutes});
      days.set(key,cell);
    }
  }
  const cells=[...days.values()].sort((a,b)=>a.day.localeCompare(b.day)||a.name.localeCompare(b.name,'zh-CN'))
    .map(r=>({...r,overloaded:r.minutes>capacityMinutes,overlap:r.items.length>1}));
  return {from,to,capacityMinutes,cells,unassigned,unscheduled};
}

// Archiving a task removes it from planning, but never erases previously approved labour from its project.
const laborSql=`WITH visible AS (
    SELECT p.id,p.name,p.budget,p.version,p.manager_id FROM projects p
    WHERE ${canSeeProject} AND ($4::uuid IS NULL OR p.id=$4)
  ), labor AS (
    SELECT t.project_id,e.id,t.id AS "taskId",t.title,e.member_id AS "memberId",m.name,
       e.minutes,e.work_date AS "workDate",r.hourly_rate AS "hourlyRate",
       round(e.minutes*r.hourly_rate/60,2) AS amount
    FROM visible p JOIN tasks t ON t.project_id=p.id JOIN time_entries e ON e.task_id=t.id
    JOIN members m ON m.id=e.member_id
    LEFT JOIN LATERAL (
      SELECT hourly_rate FROM project_hourly_rates r
      WHERE r.project_id=p.id AND (r.member_id IS NULL OR r.member_id=e.member_id) AND r.effective_on<=e.work_date
      ORDER BY (r.member_id IS NOT NULL) DESC,r.effective_on DESC LIMIT 1
    ) r ON true WHERE e.status='approved'
  )`;
interface Cost {
  id:string;name:string;version:number;managerId:string;budget:string;labor:string;
  expenses:string;total:string;balance:string;unpriced:number;approvedMinutes:number;
}
async function costSummary(db:DB,actor:Actor,projectId:string|null=null){
  costsAllowed(actor);
  const {rows}=await db.query<Cost>(laborSql+`, costs AS (
    SELECT p.*,coalesce(l.amount,0.00) labor,coalesce(e.amount,0.00) expenses,
      coalesce(l.unpriced,0) unpriced,coalesce(l.minutes,0)::float8 AS "approvedMinutes"
    FROM visible p LEFT JOIN (
      SELECT project_id,sum(amount) amount,count(*) FILTER (WHERE amount IS NULL)::int unpriced,sum(minutes) minutes
      FROM labor GROUP BY project_id
    ) l ON l.project_id=p.id LEFT JOIN (
      SELECT project_id,sum(amount) amount FROM project_expenses WHERE voided_at IS NULL GROUP BY project_id
    ) e ON e.project_id=p.id
  ) SELECT id,name,version,manager_id AS "managerId",budget,labor,expenses,unpriced,"approvedMinutes",
    labor+expenses AS total,budget-labor-expenses AS balance FROM costs ORDER BY name,id`,[...accessArgs(actor),projectId]);
  return rows.map(row=>({...row,canEdit:actor.actions.includes('cost:edit')&&canManage(actor,row.managerId)}));
}
async function ledger(db:PoolClient,actor:Actor,projectId:string) {
  const [summary]=await costSummary(db,actor,projectId);
  if(!summary)fail(404,'项目不存在或无权访问');
  const labor=await db.query(laborSql+` SELECT * FROM labor ORDER BY "workDate" DESC,id`,[...accessArgs(actor),projectId]);
  const expenses=await db.query(`SELECT id,description,category,spent_on AS "spentOn",amount,voucher,version,
    voided_at AS "voidedAt",void_reason AS "voidReason" FROM project_expenses WHERE project_id=$1
    ORDER BY spent_on DESC,created_at DESC`,[projectId]);
  const rates=await db.query(`SELECT r.id,r.member_id AS "memberId",m.name,r.effective_on AS "effectiveOn",
    r.hourly_rate AS "hourlyRate",r.version FROM project_hourly_rates r LEFT JOIN members m ON m.id=r.member_id
    WHERE project_id=$1 ORDER BY effective_on DESC,r.created_at DESC`,[projectId]);
  return {summary,labor:labor.rows,expenses:expenses.rows,rates:rates.rows};
}

async function costWrite(db:PoolClient,actor:Actor,projectId:string,kind:'rates'|'expenses',input:Body,id?:string,voiding=false) {
  costsAllowed(actor);
  const p=await getProject(db,actor,projectId,true);
  checkManager(actor,p,'cost:edit');
  const rate=kind==='rates';
  const table=rate?'project_hourly_rates':'project_expenses';
  const previous=id?(await db.query(`SELECT * FROM ${table} WHERE project_id=$1 AND id=$2 FOR UPDATE`,[p.id,id])).rows[0]:null;
  if(id&&!previous)fail(404,'记录不存在');
  if(previous) {
    checkVersion(input,previous);
    if(previous.voided_at)fail(409,'已作废费用不能再次修改');
  }
  if(voiding){
    const reason=text(input.reason,'作废原因',500);
    await db.query(`UPDATE project_expenses SET voided_at=now(),voided_by=$2,void_reason=$3,version=version+1 WHERE id=$1`,[id,actor.memberId,reason]);
    await audit(db,actor,'expense.void',id!,{projectId:p.id,reason});
    return {id};
  }
  const save=async()=>{
    let row;
    if(rate){
      const hourlyRate=currency(input.hourlyRate,true);
      if(previous){
        row=(await db.query('UPDATE project_hourly_rates SET hourly_rate=$1,version=version+1 WHERE id=$2 RETURNING id',[hourlyRate,id])).rows[0];
      } else {
        const memberId=readId(input.memberId);
        if(memberId)await activeMembers(db,[memberId],p.id);
        row=(await db.query(`INSERT INTO project_hourly_rates(project_id,member_id,effective_on,hourly_rate,created_by)
          VALUES($1,$2,$3,$4,$5) RETURNING id`,[p.id,memberId,dateOf(input.effectiveOn),hourlyRate,actor.memberId])).rows[0];
      }
    }else{
      const values=[option(input.category??previous?.category,['travel','purchase','external','other']),
        text(input.description??previous?.description,'费用说明',500),currency(input.amount??previous?.amount),
        dateOf(input.spentOn??previous?.spent_on),text(input.voucher??previous?.voucher??'','凭证号',100,false)];
      row=previous
        ? (await db.query(`UPDATE project_expenses SET category=$1,description=$2,amount=$3,spent_on=$4,
            voucher=$5,version=version+1,updated_at=now() WHERE id=$6 RETURNING id`,[...values,id])).rows[0]
        : (await db.query(`INSERT INTO project_expenses(category,description,amount,spent_on,voucher,project_id,created_by)
            VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id`,[...values,p.id,actor.memberId])).rows[0];
    }
    await audit(db,actor,kind+(previous?'.update':'.create'),row.id,{projectId:p.id,previous:previous?.hourly_rate??previous?.amount,
      current:rate?input.hourlyRate:input.amount??previous?.amount});
    return row.id;
  };
  return {id:previous?await save():await once(db,actor,kind+':'+p.id,input,save)};
}

async function portfolios(db:DB,actor:Actor){
  const {rows}=await db.query(`SELECT f.id,f.name,f.objective,f.target_date AS "targetDate",f.version,
      ARRAY(SELECT p.id FROM portfolio_projects fp JOIN projects p ON p.id=fp.project_id
        WHERE fp.portfolio_id=f.id AND ${canSeeProject} ORDER BY p.name,p.id) AS "projectIds"
    FROM portfolios f WHERE f.owner_id=$1 AND f.archived_at IS NULL ORDER BY f.updated_at DESC`,accessArgs(actor));
  const projects=await delivery(db,actor);
  const costs=canCost(actor)?await costSummary(db,actor):null;
  return rows.map(row=>{
    const ids=new Set<string>(row.projectIds);
    const selected=projects.filter(p=>ids.has(p.id));
    const summary=totals(selected);
    const ledger=costs?.filter(c=>ids.has(c.id));
    return {...row,summary,projects:selected,...(ledger?{costs:{
      budget:sumMoney(ledger.map(r=>r.budget)),total:sumMoney(ledger.map(r=>r.total)),
      balance:sumMoney(ledger.map(r=>r.balance)),unpriced:ledger.reduce((n,r)=>n+r.unpriced,0)
    }}:{})};
  });
}

function templateItems(value:unknown){
  if(!Array.isArray(value)||value.length<1||value.length>100)fail(400,'模板需要 1 到 100 个工作项');
  let depth=0;
  return value.map(raw=>{
    const item=asObject(raw);
    depth=integer(item.depth??1,1,Math.min(3,depth+1),'任务层级');
    return {title:text(item.title,'任务标题',300),depth,startDay:integer(item.startDay??1,1,3650,'开始日'),
      duration:integer(item.duration??1,1,3650,'持续天数'),estimatedHours:minutesOf(item.estimatedHours??0)/60};
  });
}
type Library='templates'|'portfolios';
async function libraryWrite(db:PoolClient,actor:Actor,kind:Library,input:Body,id?:string,archive=false){
  authorize(actor);
  requireAction(actor,'management:edit');
  const template=kind==='templates',table=template?'project_templates':'portfolios';
  if(id){
    const {rows:[previous]}=await db.query(`SELECT version FROM ${table}
      WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL FOR UPDATE`,[id,actor.memberId]);
    if(!previous)fail(404,'记录不存在');
    checkVersion(input,previous);
    if(archive){
      await db.query(`UPDATE ${table} SET archived_at=now(),version=version+1 WHERE id=$1`,[id]);
      await audit(db,actor,kind+'.archive',id);
      return {id};
    }
  }
  const save=async()=>{
    const name=text(input.name,'名称');
    let savedId:string;
    if(template){
      const values=[name,text(input.description??'','说明',2000,false),JSON.stringify(templateItems(input.items))];
      savedId=(id?await db.query(`UPDATE project_templates SET name=$1,description=$2,items=$3,
        version=version+1,updated_at=now() WHERE id=$4 RETURNING id`,[...values,id]):
        await db.query(`INSERT INTO project_templates(name,description,items,owner_id)
          VALUES($1,$2,$3,$4) RETURNING id`,[...values,actor.memberId])).rows[0].id;
    }else{
      const ids=idsOf(input.projectIds);
      if(!ids.length)fail(400,'请至少选择一个项目');
      const visible=await db.query(`SELECT p.id FROM projects p WHERE ${canSeeProject}
        AND p.id=ANY($4::uuid[]) ORDER BY p.id FOR SHARE`,[...accessArgs(actor),ids]);
      if(visible.rowCount!==ids.length)fail(404,'所选项目不存在或已无权查看');
      const values=[name,text(input.objective??'','组合目标',2000,false),date(input.targetDate)];
      savedId=(id?await db.query(`UPDATE portfolios SET name=$1,objective=$2,target_date=$3,
        version=version+1,updated_at=now() WHERE id=$4 RETURNING id`,[...values,id]):
        await db.query(`INSERT INTO portfolios(name,objective,target_date,owner_id)
          VALUES($1,$2,$3,$4) RETURNING id`,[...values,actor.memberId])).rows[0].id;
      if(id)await db.query('DELETE FROM portfolio_projects WHERE portfolio_id=$1',[id]);
      await db.query('INSERT INTO portfolio_projects(portfolio_id,project_id) SELECT $1,unnest($2::uuid[])',[savedId,ids]);
    }
    await audit(db,actor,kind+(id?'.update':'.create'),savedId);
    return savedId;
  };
  return {id:id?await save():await once(db,actor,kind,input,save)};
}

async function instantiate(db:PoolClient,actor:Actor,id:string,input:Body){
  authorize(actor);
  requireAction(actor,'management:edit');
  requireAction(actor,'project:create');
  requireAction(actor,'task:create');
  const {rows:[template]}=await db.query(`SELECT items,version FROM project_templates
    WHERE id=$1 AND owner_id=$2 AND archived_at IS NULL FOR SHARE`,[id,actor.memberId]);
  if(!template)fail(404,'模板不存在或无权访问');
  const projectId=await once(db,actor,'instantiate:'+id,input,async()=>{
    checkVersion(input,template);
    const startDate=dateOf(input.startDate);
    const items=templateItems(template.items);
    const project=await saveProject(db,actor,{
      name:input.name,description:input.description,startDate,
      endDate:offset(startDate,Math.max(...items.map(i=>i.startDay+i.duration-2))),
      memberIds:input.memberIds,customFields:input.projectFields
    });
    const parents:string[]=[];
    for(const item of items){
      const task=await createTask(db,actor,{
        projectId:project.id,parentId:parents[item.depth-1]??null,title:item.title,
        estimatedHours:item.estimatedHours,customFields:input.taskFields,
        startDate:offset(startDate,item.startDay-1),endDate:offset(startDate,item.startDay+item.duration-2)
      });
      parents[item.depth]=task.id;
    }
    await audit(db,actor,'template.instantiate',project.id,{templateId:id,version:template.version,count:items.length});
    return project.id;
  });
  await getProject(db,actor,projectId);
  return {projectId};
}

type Path={projectId:string;id:string};
export async function registerManagement(app:FastifyInstance,pool:Pool){
  // All sections of one report must see the same ledger and permissions.
  const read=<T>(fn:(db:PoolClient)=>Promise<T>)=>tx(pool,async db=>{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');
    return ok(await fn(db));
  });
  app.get<{Querystring:Query}>(prefix+'/reports',async req=>{
    authorize(req.actor,req.query);
    const rows=await delivery(pool,req.actor,readId(req.query.projectId));
    return ok({rows,summary:totals(rows)});
  });
  app.get<{Querystring:Query}>(prefix+'/resources',async req=>{
    authorize(req.actor,req.query);
    return read(db=>resources(db,req.actor,req.query));
  });
  app.get<{Querystring:Query}>(prefix+'/costs',async req=>{
    authorize(req.actor,req.query);
    return ok(await costSummary(pool,req.actor));
  });
  app.get<{Params:Path;Querystring:Query}>(prefix+'/costs/:projectId',async req=>{
    authorize(req.actor,req.query);
    return read(db=>ledger(db,req.actor,idOf(req.params.projectId)));
  });
  for(const kind of ['expenses','rates'] as const){
    const url=prefix+'/costs/:projectId/'+kind;
    app.post<{Params:Path}>(url,async req=>ok(await tx(pool,db=>
      costWrite(db,req.actor,idOf(req.params.projectId),kind,asObject(req.body)))));
    app.patch<{Params:Path}>(url+'/:id',async req=>ok(await tx(pool,db=>
      costWrite(db,req.actor,idOf(req.params.projectId),kind,asObject(req.body),idOf(req.params.id)))));
  }
  app.post<{Params:Path}>(prefix+'/costs/:projectId/expenses/:id/void',async req=>ok(await tx(pool,db=>
    costWrite(db,req.actor,idOf(req.params.projectId),'expenses',asObject(req.body),idOf(req.params.id),true))));
  app.get<{Querystring:Query}>(prefix+'/portfolios',async req=>{
    authorize(req.actor,req.query);
    return read(db=>portfolios(db,req.actor));
  });
  app.get(prefix+'/templates',async req=>{
    authorize(req.actor);
    return ok((await pool.query(`SELECT id,name,description,items,version FROM project_templates
      WHERE owner_id=$1 AND archived_at IS NULL ORDER BY updated_at DESC`,[req.actor.memberId])).rows);
  });
  for(const kind of ['portfolios','templates'] as const){
    const url=prefix+'/'+kind;
    app.post(url,async req=>ok(await tx(pool,db=>libraryWrite(db,req.actor,kind,asObject(req.body)))));
    app.put<{Params:Path}>(url+'/:id',async req=>ok(await tx(pool,db=>
      libraryWrite(db,req.actor,kind,asObject(req.body),idOf(req.params.id)))));
    app.post<{Params:Path}>(url+'/:id/archive',async req=>ok(await tx(pool,db=>
      libraryWrite(db,req.actor,kind,asObject(req.body),idOf(req.params.id),true))));
  }
  app.post<{Params:Path}>(prefix+'/templates/:id/instantiate',async req=>ok(await tx(pool,db=>
    instantiate(db,req.actor,idOf(req.params.id),asObject(req.body)))));
}
