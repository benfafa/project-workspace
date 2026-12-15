import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, dateOf, fail, idOf, minutesOf, ok, requireAction, tx } from './platform.js';
import { activeMembers, checkVersion, option, priorities, readId, text, type DB, type Body } from './project-utils.js';
import { createTask, listTasks } from './tasks.js';

const statuses=['todo','progress','done'] as const;
const prefix='/api/v1/affairs';
const visibility=`(a.assignee_id=$1 OR EXISTS (
    SELECT 1 FROM affair_participants ap WHERE ap.affair_id=a.id AND ap.member_id=$1
  ) OR ($2::boolean AND (
    $3::text='all' OR ($3='department' AND m.department_id=$4::uuid)
    OR ($3='project' AND a.created_by=$1)
  )))`;
function access(actor:Actor) {
  return [actor.memberId,actor.actions.includes('affair:manage'),actor.scope,actor.departmentId];
}

export async function listAffairs(db:DB, actor:Actor, mine=false, id?:string) {
  requireAction(actor,'affair:view');
  const result=await db.query(`
    SELECT a.id, a.title, a.description, a.assignee_id AS "assigneeId", m.name AS "assigneeName",
           a.start_date AS "startDate", a.end_date AS "endDate", a.version, a.priority, a.status,
           a.estimated_minutes / 60.0 AS "estimatedHours", a.converted_task_id AS "convertedTaskId",
           (SELECT coalesce(sum(e.minutes),0)/60.0 FROM time_entries e WHERE e.affair_id=a.id) AS "actualHours",
           coalesce((SELECT jsonb_agg(jsonb_build_object('memberId',pm.id,'name',pm.name,
                     'hours',coalesce((SELECT sum(minutes) FROM time_entries e WHERE e.affair_id=a.id AND e.member_id=pm.id),0)/60.0)
                     ORDER BY pm.name,pm.id)
                     FROM affair_participants ap JOIN members pm ON pm.id=ap.member_id WHERE ap.affair_id=a.id),'[]') AS participants
      FROM affairs a JOIN members m ON m.id=a.assignee_id
      WHERE ${visibility} AND (NOT $5 OR a.assignee_id=$1 OR EXISTS (
        SELECT 1 FROM affair_participants ap WHERE ap.affair_id=a.id AND ap.member_id=$1))
        AND ($6::uuid IS NULL OR a.id=$6)
      ORDER BY a.updated_at DESC,a.id`,[...access(actor),mine,id??null]);
  return result.rows.map(row=>({...row, estimatedHours:Number(row.estimatedHours),actualHours:Number(row.actualHours),
    canEdit:row.status!=='done' && actor.actions.includes('affair:create') &&
      (row.assigneeId===actor.memberId || actor.actions.includes('affair:manage')),
    canConvert:row.status!=='done' && row.assigneeId===actor.memberId && actor.actions.includes('task:create') && actor.actions.includes('affair:create')}));
}

async function lockAffair(db:PoolClient,actor:Actor,id:string) {
  requireAction(actor,'affair:view');
  const row=(await db.query(`SELECT a.* FROM affairs a JOIN members m ON m.id=a.assignee_id
    WHERE ${visibility} AND a.id=$5 FOR UPDATE OF a`,[...access(actor),id])).rows[0];
  if(!row) fail(404,'事务不存在或无权查看');
  return row;
}

async function assertAssignable(db:PoolClient,actor:Actor,assignee:string) {
  if(assignee===actor.memberId) return;
  requireAction(actor,'affair:manage');
  if(actor.scope==='all') return;
  if(actor.scope==='department' && actor.departmentId && (await db.query(
    'SELECT 1 FROM members WHERE id=$1 AND department_id=$2',[assignee,actor.departmentId])).rowCount) return;
  if(actor.scope==='project' && (await db.query(`SELECT 1 FROM project_members pm JOIN projects p ON p.id=pm.project_id
    WHERE p.manager_id=$1 AND pm.member_id=$2 AND p.archived_at IS NULL`,[actor.memberId,assignee])).rowCount) return;
  fail(403,'只能改派给授权范围内的成员');
}

export async function saveAffair(db:PoolClient,actor:Actor,input:Body,id?:string) {
  requireAction(actor,'affair:create');
  requireAction(actor,'affair:view');
  const prev=id ? await lockAffair(db,actor,id) : null;
  if(prev) {
    if(prev.assignee_id!==actor.memberId) requireAction(actor,'affair:manage');
    if(prev.status==='done') fail(409,'已完成的事务不可编辑');
    checkVersion(input,prev);
  }
  const title=text(input.title??prev?.title,'标题',300);
  const description=text(input.description??prev?.description??'','描述',10000,false);
  const start=dateOf(input.startDate??prev?.start_date);
  const end=dateOf(input.endDate??prev?.end_date??start);
  if(end<start) fail(400,'结束日期不能早于开始日期');
  const priority=option(input.priority??prev?.priority??'medium',priorities);
  const status=option(input.status??prev?.status??'todo',statuses);
  if(prev && statuses.indexOf(status)<statuses.indexOf(prev.status)) fail(409,'事务状态不能回退');
  const assignee=idOf(input.assigneeId??prev?.assignee_id??actor.memberId);
  const minutes=input.estimatedHours===undefined ? prev?.estimated_minutes??0 : minutesOf(input.estimatedHours);
  const people=input.participants??(id ? (await db.query('SELECT member_id AS "memberId" FROM affair_participants WHERE affair_id=$1',[id])).rows:[]);
  if(!Array.isArray(people)||people.length>200) fail(400,'参与人列表无效');
  const participants=[...new Set(people.map(x=>idOf(asObject(x).memberId,'参与人')))].filter(x=>x!==assignee);
  await activeMembers(db,[assignee,...participants]);
  if(assignee!==prev?.assignee_id) await assertAssignable(db,actor,assignee);
  const values=[title,description,assignee,start,end,priority,minutes,status];
  if(id) {
    await db.query(`UPDATE affairs SET title=$1,description=$2,assignee_id=$3,start_date=$4,end_date=$5,
      priority=$6,estimated_minutes=$7,status=$8,updated_at=now(),version=version+1 WHERE id=$9`,[...values,id]);
    await db.query('DELETE FROM affair_participants WHERE affair_id=$1',[id]);
  } else {
    id=(await db.query<{id:string}>(`INSERT INTO affairs
      (title,description,assignee_id,start_date,end_date,priority,estimated_minutes,status,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,[...values,actor.memberId])).rows[0].id;
  }
  if(participants.length) await db.query('INSERT INTO affair_participants SELECT $1,unnest($2::uuid[])',[id,participants]);
  await audit(db,actor,prev?'affair.update':'affair.create',id,{status,assignee,start,end});
  return (await listAffairs(db,actor,false,id))[0]??{id};
}

async function convert(db:PoolClient,actor:Actor,id:string,input:Body) {
  requireAction(actor,'affair:create');
  requireAction(actor,'task:create');
  requireAction(actor,'task:view');
  const row=await lockAffair(db,actor,id);
  if(row.assignee_id!==actor.memberId) fail(403,'只能转换本人负责的事务');
  const projectId=idOf(input.projectId);
  const top=readId(input.taskId), child=readId(input.subTaskId);
  if(child && !top) fail(400,'请先选择父任务');
  const parent=child||top||readId(input.parentId);
  if(row.converted_task_id) {
    const task=(await listTasks(db,actor,{projectId})).find(t=>t.id===row.converted_task_id);
    if(!task || (task.parentId??null)!==parent) fail(409,'该事务已转换，请刷新');
    return task;
  }
  if(row.status==='done') fail(409,'已完成的事务不能转换');
  if(input.version!==undefined) checkVersion(input,row);
  if(top) {
    const parents=await listTasks(db,actor,{projectId});
    if(!parents.some(t=>t.id===top && !t.parentId) || (child && !parents.some(t=>t.id===child && t.parentId===top)))
      fail(400,'任务层级或项目不匹配');
  }
  const people=await db.query('SELECT member_id FROM affair_participants WHERE affair_id=$1',[id]);
  const task=await createTask(db,actor,{
    title:row.title,description:row.description,priority:row.priority,startDate:row.start_date,endDate:row.end_date,
    estimatedHours:row.estimated_minutes/60,assigneeId:row.assignee_id,participantIds:people.rows.map(r=>r.member_id),
    projectId,parentId:parent,customFields:input.customFields
  },{fromAffair:true});
  await db.query(`UPDATE time_entries SET task_id=$1,affair_id=NULL,source_affair_id=$2,updated_at=now(),version=version+1 WHERE affair_id=$2`,[task.id,id]);
  await db.query(`UPDATE affairs SET converted_task_id=$1,status='done',version=version+1,updated_at=now() WHERE id=$2`,[task.id,id]);
  await audit(db,actor,'affair.convert',id,{taskId:task.id,projectId});
  return (await listTasks(db,actor,{projectId})).find(t=>t.id===task.id)??task;
}

export async function registerAffairs(app:FastifyInstance,pool:Pool) {
  app.get(prefix,async req=>{
    const {scope='mine'}=req.query as {scope?:string};
    return ok(await listAffairs(pool,req.actor,option(scope,['mine','all'])==='mine'));
  });
  app.get(prefix+'/summary',async req=>{
    const rows=await listAffairs(pool,req.actor,(req.query as Body).scope!=='all');
    return ok({total:rows.length,openCount:rows.filter(a=>a.status!=='done').length,affairHours:rows.reduce((n,a)=>n+a.actualHours,0)});
  });
  app.post(prefix,async req=>ok(await tx(pool,db=>saveAffair(db,req.actor,asObject(req.body)))));
  app.patch(prefix+'/:id',async req=>ok(await tx(pool,db=>saveAffair(db,req.actor,asObject(req.body),idOf((req.params as Body).id)))));
  app.post(prefix+'/:id/convert',async req=>ok(await tx(pool,db=>convert(db,req.actor,idOf((req.params as Body).id),asObject(req.body)))));
  app.post(prefix+'/:id/hours',async req=>ok(await tx(pool,async db=>{
    const id=idOf((req.params as Body).id);
    const actor=req.actor;
    requireAction(actor,'timesheet:edit');
    const input=asObject(req.body), minutes=minutesOf(input.hours,24);
    if(minutes===0) fail(400,'请至少登记一分钟');
    const row=await lockAffair(db,actor,id);
    if(row.status==='done') fail(409,'已完成的事务不能登记工时');
    if(row.assignee_id!==actor.memberId && !(await db.query('SELECT 1 FROM affair_participants WHERE affair_id=$1 AND member_id=$2',[id,actor.memberId])).rowCount) fail(403,'仅负责人或参与人可登记工时');
    const date=input.date ? dateOf(input.date) : null;
    const description=text(input.description??'','备注',1000,false);
    const record=(await db.query(`INSERT INTO time_entries (affair_id,member_id,work_date,minutes,description)
      VALUES($1,$2,coalesce($3::date,current_date),$4,$5) RETURNING id,work_date AS date,minutes`,[id,actor.memberId,date,minutes,description])).rows[0];
    await audit(db,actor,'time_entry.create',record.id,{affairId:id,minutes});
    return record;
  })));
}
