import {alertTask,recipients} from './task-alerts.js';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, minutesOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, type ProjectLock, accessArgs, activeMembers, canManage, canSeeProject, canSeeTask,
  checkVersion, date, fields, getProject, idsOf, option, priorities, range, readId, text,
} from './project-utils.js';

const columns = {
  pending:'todo', in_progress:'progress', submitted:'review', reviewing:'review', completed:'done'
} as const;
type Status = keyof typeof columns;
type Column = typeof columns[Status];
const statuses = Object.keys(columns) as Status[];
const boardKeys = ['todo','progress','review','done'] as const;
const columnStatus: Record<Column, Status> = {
  todo:'pending', progress:'in_progress', review:'submitted', done:'completed'
};

export interface TaskRow {
  id:string; title:string; taskId:string; subTaskId:string|null; parentId:string|null;
  level:'task'|'subtask'|'minitask'; priority:string; status:Status; column:Column;
  description:string; tag:string; assigneeId:string|null; assignee:string; createdBy:string;
  projectId:string; projectName:string; projectStatus:string; managerId:string;
  participantIds:string[]; dependencies:string[]; customFields:Body;
  progress:number; storyPoints:number; estimatedHours:number; actualHours:number;
  startDate:string|null; endDate:string|null; due:string|null; version:number; canEdit:boolean;
  createdAt:Date; updatedAt:Date;
}

type Filters = {projectId?:string;scope?:string;column?:string;id?:string};

export async function listTasks(db: DB, actor: Actor, filters: Filters = {}): Promise<TaskRow[]> {
  requireAction(actor,'project:view');
  requireAction(actor,'task:view');
  const projectId = filters.projectId ? idOf(filters.projectId) : null;
  const id = filters.id ? idOf(filters.id) : null;
  const scope = option(filters.scope || 'all',['all','mine','unassigned']);
  const column = filters.column ? option(filters.column,boardKeys) : null;
  const result = await db.query<TaskRow>(`
    SELECT EXISTS(SELECT 1 FROM task_watches w WHERE w.task_id=t.id AND w.member_id=$1) AS watching,t.id,t.title,t.description,t.tag,t.status,t.priority,t.progress,t.version,
      COALESCE(parent.parent_id,t.parent_id,t.id) AS "taskId",
      CASE WHEN parent.parent_id IS NOT NULL THEN t.parent_id WHEN t.parent_id IS NOT NULL THEN t.id END AS "subTaskId",
      CASE WHEN parent.parent_id IS NOT NULL THEN 'minitask' WHEN t.parent_id IS NOT NULL THEN 'subtask' ELSE 'task' END AS level,
      t.parent_id AS "parentId",t.project_id AS "projectId",p.name AS "projectName",p.status AS "projectStatus",
      p.manager_id AS "managerId",t.assignee_id AS "assigneeId",COALESCE(m.name,'') AS assignee,
      t.start_date AS "startDate",t.end_date AS "endDate",t.due,t.created_by AS "createdBy",
      t.created_at AS "createdAt",t.updated_at AS "updatedAt",t.custom_fields AS "customFields",
      t.estimated_minutes/60.0::float8 AS "estimatedHours",t.story_points::float8 AS "storyPoints",
      COALESCE((SELECT sum(minutes) FROM time_entries e WHERE e.task_id=t.id AND e.status<>'rejected'
        AND ($2<>'self' OR e.member_id=$1)),0)/60.0::float8 AS "actualHours",
      ARRAY(SELECT tp.member_id FROM task_participants tp WHERE tp.task_id=t.id ORDER BY tp.member_id) AS "participantIds",
      ARRAY(SELECT d.depends_on_id FROM task_dependencies d
        WHERE d.task_id=t.id AND EXISTS (SELECT 1 FROM tasks t WHERE t.id=d.depends_on_id AND ${canSeeTask})
        ORDER BY d.depends_on_id) AS dependencies
    FROM tasks t JOIN projects p ON p.id=t.project_id LEFT JOIN members m ON m.id=t.assignee_id
    LEFT JOIN tasks parent ON parent.id=t.parent_id
    WHERE ${canSeeProject} AND ${canSeeTask} AND ($4::uuid IS NULL OR t.project_id=$4)
      AND ($5::uuid IS NULL OR t.id=$5)
      AND ($6::text='all' OR ($6='unassigned' AND t.status='pending' AND t.assignee_id IS NULL
        AND EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id=p.id AND pm.member_id=$1))
        OR ($6='mine' AND (t.assignee_id=$1 OR EXISTS (
        SELECT 1 FROM task_participants mine WHERE mine.task_id=t.id AND mine.member_id=$1))))
    ORDER BY t.created_at DESC,t.id`,[...accessArgs(actor),projectId,id,scope]);
  return result.rows.map(row => ({
    ...row, column: columns[row.status],
    canEdit: actor.actions.includes('task:edit') && (row.assigneeId===actor.memberId || canManage(actor,row.managerId))
  })).filter(row=>!column || row.column===column);
}

export async function findTask(db:DB,actor:Actor,id:string) {
  const row = (await listTasks(db,actor,{id}))[0];
  if (!row) fail(404,'任务不存在或无权访问');
  return row;
}

// Writers obtain the project lock first. Dependency checks can then see edges
// committed by a previous writer, including the inverse of the proposed edge.
async function lockTask(db:PoolClient,actor:Actor,id:string) {
  const task = await findTask(db,actor,id);
  const project = await getProject(db,actor,task.projectId,true);
  await db.query('SELECT id FROM tasks WHERE id=$1 FOR UPDATE',[id]);
  return { project, task: await findTask(db,actor,id) };
}

async function setDependencies(db: PoolClient, actor: Actor, projectId: string, taskId: string, ids: string[]) {
  if (ids.includes(taskId)) fail(400,'任务不能依赖自己');
  if (ids.length) {
    const targets = await db.query(`SELECT t.id FROM tasks t JOIN projects p ON p.id=t.project_id
      WHERE ${canSeeProject} AND ${canSeeTask} AND t.project_id=$4 AND t.id=ANY($5::uuid[])`,
      [...accessArgs(actor),projectId,ids]);
    if (targets.rowCount !== ids.length) fail(400,'前置任务必须是当前项目内可访问的任务');
    const cycle = await db.query(`WITH RECURSIVE path(id) AS (
      SELECT unnest($1::uuid[]) UNION
      SELECT d.depends_on_id FROM task_dependencies d JOIN path ON d.task_id=path.id
      WHERE d.project_id=$2
    ) SELECT 1 FROM path WHERE id=$3 LIMIT 1`,[ids,projectId,taskId]);
    if (cycle.rowCount) fail(409,'前置依赖形成了循环');
  }
  if (actor.scope==='self') {
    // An edit must not remove links which were omitted from this member's payload.
    await db.query(`DELETE FROM task_dependencies d USING tasks t
      WHERE d.task_id=$3 AND t.id=d.depends_on_id AND ${canSeeTask}`,[actor.memberId,actor.scope,taskId]);
  } else {
    await db.query('DELETE FROM task_dependencies WHERE task_id=$1',[taskId]);
  }
  await db.query(`INSERT INTO task_dependencies(project_id,task_id,depends_on_id)
    SELECT $1,$2,id FROM unnest($3::uuid[]) id`,[projectId,taskId,ids]);
}

async function taskEvent(db:PoolClient,actor:Actor,id:string,action:string,detail:Body) {
  await db.query(`INSERT INTO task_events(task_id,actor_id,action,detail)
    VALUES ($1,$2,$3,$4)`,[id,actor.memberId,action,detail]);
  await audit(db,actor,action,id,detail);
  if(action==='task.update'||action==='task.status_changed')await alertTask(db,actor,id,action);
}

function statusOf(input: Body, previous?: TaskRow): Status {
  if (input.status !== undefined) return option(input.status,statuses);
  if (input.column !== undefined) return columnStatus[option(input.column,boardKeys)];
  return previous?.status ?? 'pending';
}

async function saveTask(db:PoolClient,actor:Actor,project:ProjectLock,input:Body,previous?:TaskRow,fromAffair=false) {
  if (previous) {
    if (!previous.canEdit) fail(403,'只能修改自己负责或管理的任务');
    checkVersion(input,previous);
    if ((input.projectId !== undefined && idOf(input.projectId)!==previous.projectId)
        || (input.parentId !== undefined && readId(input.parentId)!==previous.parentId)) {
      fail(400,'不支持修改任务所属项目或父任务');
    }
  }
  const title = text(input.title ?? previous?.title,'任务标题',300);
  const description = text(input.description ?? previous?.description ?? '','任务描述',20000,false);
  const tag = text(input.tag ?? previous?.tag ?? '','标签',100,false);
  const priority = option(input.priority ?? previous?.priority ?? 'medium',priorities);
  const status = statusOf(input,previous);
  const {start,end} = range(input,{start_date:previous?.startDate,end_date:previous?.endDate});
  const due = date(input.due === undefined ? previous?.due : input.due);
  const progress = input.progress ?? (previous?.status==='completed' && status!=='completed' ? 0 : previous?.progress ?? 0);
  if (typeof progress!=='number' || !Number.isInteger(progress) || progress<0 || progress>100) fail(400,'进度应为 0 到 100 的整数');
  const minutes = minutesOf(input.estimatedHours ?? previous?.estimatedHours ?? 0);
  const points = input.storyPoints ?? previous?.storyPoints ?? 0;
  if (typeof points!=='number' || !/^\d{1,6}(\.\d{1,2})?$/.test(String(points))) fail(400,'故事点数值无效');
  const custom = await fields(db,'task',input,previous?.customFields);
  const assignee = input.assigneeId === undefined ? (previous ? previous.assigneeId : actor.memberId) : readId(input.assigneeId);
  const participants = input.participantIds === undefined ? previous?.participantIds ?? [] : idsOf(input.participantIds);
  const canDispatch = actor.actions.includes('task:dispatch') && canManage(actor,project.manager_id);
  const participantsChanged = [...participants].sort().join() !== (previous?.participantIds ?? []).join();
  if (!canDispatch && ((assignee !== (previous ? previous.assigneeId : actor.memberId)) ||
      (!fromAffair && participantsChanged))) {
    fail(403,'没有调整任务负责人或参与人的权限');
  }
  await activeMembers(db,assignee ? [assignee,...participants] : participants,project.id);

  const values = [title,description,priority,tag,assignee,start,end,due,status,
    status==='completed' ? 100 : progress,minutes,points,custom];
  let taskId: string;
  if (previous) {
    taskId = previous.id;
    await db.query(`UPDATE tasks SET title=$1,description=$2,priority=$3,tag=$4,assignee_id=$5,
        start_date=$6,end_date=$7,due=$8,status=$9,progress=$10,estimated_minutes=$11,story_points=$12,
        custom_fields=$13,updated_at=now(),version=version+1 WHERE id=$14`,[...values,taskId]);
  } else {
    const parentId = readId(input.parentId);
    if (parentId) {
      const parent = await findTask(db,actor,parentId);
      if (parent.projectId !== project.id) fail(400,'父任务与子任务必须属于同一项目');
      if (parent.level==='minitask') fail(400,'任务最多三级');
    }
    const created = await db.query<{id:string}>(`INSERT INTO tasks(title,description,priority,tag,assignee_id,
      start_date,end_date,due,status,progress,estimated_minutes,story_points,custom_fields,project_id,parent_id,created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [...values,project.id,parentId,actor.memberId]);
    taskId = created.rows[0].id;
  }
  if (participantsChanged) {
    await db.query('DELETE FROM task_participants WHERE task_id=$1',[taskId]);
    await db.query('INSERT INTO task_participants(task_id,member_id) SELECT $1,id FROM unnest($2::uuid[]) id',[taskId,participants]);
  }
  if (input.dependencies !== undefined) {
    await setDependencies(db,actor,project.id,taskId,idsOf(input.dependencies));
  }
  const action = !previous ? 'task.create' : previous.status!==status ? 'task.status_changed' : 'task.update';
  await taskEvent(db,actor,taskId,action,{
    projectId:project.id,fields:Object.keys(input),previousStatus:previous?.status,status,
    previousAssigneeId:previous?.assigneeId,assigneeId:assignee,startDate:start,endDate:end,
    previousProgress:previous?.progress,progress:values[9]
  });
  return findTask(db,actor,taskId);
}

// Used by both the task route and affair conversion. The caller owns the transaction.
export async function createTask(db:PoolClient,actor:Actor,input:Body,options:{fromAffair?:boolean}={}): Promise<TaskRow> {
  requireAction(actor,'task:create');
  requireAction(actor,'task:view');
  const project = await getProject(db,actor,idOf(input.projectId),true);
  return saveTask(db,actor,project,input,undefined,options.fromAffair);
}

async function taskDetail(db:DB,actor:Actor,id:string) {
  const task = await findTask(db,actor,id);
  const [siblings,comments,events] = await Promise.all([
    listTasks(db,actor,{projectId:task.projectId}),
    db.query(`SELECT c.id,c.reply_to AS "replyTo",c.mentions,
      ARRAY(SELECT name FROM members WHERE id=ANY(c.mentions)) AS "mentionNames",c.member_id AS "memberId",m.name AS "user",c.category,c.content,c.created_at AS time
      FROM tasks t JOIN projects p ON p.id=t.project_id JOIN task_comments c ON c.task_id=t.id
      JOIN members m ON m.id=c.member_id
      WHERE ${canSeeProject} AND ${canSeeTask} AND t.id=$4 AND c.deleted_at IS NULL
      ORDER BY c.created_at,c.id`,[...accessArgs(actor),id]),
    db.query(`SELECT e.id,e.action,e.detail,e.actor_id AS "memberId",m.name AS "user",e.created_at AS time
      FROM tasks t JOIN projects p ON p.id=t.project_id JOIN task_events e ON e.task_id=t.id
      JOIN members m ON m.id=e.actor_id WHERE ${canSeeProject} AND ${canSeeTask} AND t.id=$4
      ORDER BY e.created_at DESC,e.id LIMIT 100`,[...accessArgs(actor),id])
  ]);
  const children = siblings.filter(s => s.parentId===id);
  const subTaskItems = children.map(s=>({...s,miniTasks:siblings.filter(m=>m.parentId===s.id)}));
  const attachments=actor.actions.includes('document:view')?(await db.query(
    'SELECT id,filename FROM documents WHERE task_id=$1 AND archived_at IS NULL ORDER BY created_at DESC',[id])).rows:[];
  const mentionable=actor.actions.includes('task:edit')?(await recipients(db,id,[],undefined,true)).map(r=>r.id):[];
  return {...task,mentionable,attachments,discussions:comments.rows,events:events.rows,subTaskItems,
    miniTasks:task.level==='subtask'?children:[]};
}

async function archiveTask(db:PoolClient,actor:Actor,id:string,input:Body) {
  requireAction(actor,'task:delete');
  const {project,task} = await lockTask(db,actor,id);
  if (!canManage(actor,project.manager_id) && actor.memberId!==task.assigneeId) fail(403,'没有归档此任务的权限');
  checkVersion(input,task);
  const blockers = await db.query(`SELECT 1 FROM tasks WHERE parent_id=$1 AND archived_at IS NULL
    UNION ALL SELECT 1 FROM task_dependencies d JOIN tasks t ON t.id=d.task_id
      WHERE d.depends_on_id=$1 AND t.archived_at IS NULL LIMIT 1`,[id]);
  if (blockers.rowCount) fail(409,'请先归档下级任务或解除其他任务对此任务的依赖');
  await db.query('UPDATE tasks SET archived_at=now(),updated_at=now(),version=version+1 WHERE id=$1',[id]);
  await taskEvent(db,actor,id,'task.archive',{projectId:project.id,status:task.status});
  return {id,archived:true};
}

type Path = {id:string;commentId:string};
const prefix = '/api/v1/tasks';

export async function registerTasks(app:FastifyInstance,pool:Pool) {
  app.get<{Querystring:Filters & {page?:string;pageSize?:string}}>(prefix,async req=>{
    const {projectId,scope,column,page,pageSize} = req.query;
    const rows = (await listTasks(pool,req.actor,{projectId,scope,column})).filter(t=>!req.actor.mcpProjects||req.actor.mcpProjects.includes(t.projectId));
    if (page===undefined && pageSize===undefined) return ok(rows);
    const current = Number(page ?? 1), size = Number(pageSize ?? 50);
    if (!Number.isSafeInteger(current) || current<1 || !Number.isInteger(size) || size<1 || size>500)
      fail(400,'分页参数无效');
    return ok({items:rows.slice((current-1)*size,current*size),total:rows.length,page:current,pageSize:size});
  });
  app.get<{Querystring:Filters}>(prefix+'/board',async req=>{
    const rows = await listTasks(pool,req.actor,req.query);
    const board: Record<Column,TaskRow[]> = {todo:[],progress:[],review:[],done:[]};
    for (const task of rows) board[task.column].push(task);
    return ok(board);
  });
  app.get<{Params:Path}>(prefix+'/:id',async req=>ok(await taskDetail(pool,req.actor,idOf(req.params.id))));
  app.post(prefix,async req=>ok(await tx(pool,db=>createTask(db,req.actor,asObject(req.body)))));
  app.post<{Params:Path}>(prefix+'/:id/claim',async req=>ok(await tx(pool,db=>claimTask(db,req.actor,idOf(req.params.id),asObject(req.body)))));
  app.patch<{Params:Path}>(prefix+'/:id',async req=>ok(await tx(pool,db=>updateTask(db,req.actor,idOf(req.params.id),asObject(req.body)))));
  app.put<{Params:Path}>(prefix+'/:id/status',async req=>ok(await tx(pool,async db=>{
    const {status,column,version} = asObject(req.body);
    if (status===undefined && column===undefined) fail(400,'缺少任务状态');
    const {project,task} = await lockTask(db,req.actor,idOf(req.params.id));
    return saveTask(db,req.actor,project,{status,column,version},task);
  })));
  app.post<{Params:Path}>(prefix+'/:id/archive',async req=>ok(await tx(pool,db=>
    archiveTask(db,req.actor,idOf(req.params.id),asObject(req.body)))));
  app.put<{Params:Path}>(prefix+'/:id/watch',async req=>ok(await tx(pool,async db=>{
    const {task}=await lockTask(db,req.actor,idOf(req.params.id));
    const watching=asObject(req.body).watching;
    if(typeof watching!=='boolean')fail(400,'关注状态无效');
    await db.query(watching?'INSERT INTO task_watches(task_id,member_id) VALUES($1,$2) ON CONFLICT DO NOTHING':
      'DELETE FROM task_watches WHERE task_id=$1 AND member_id=$2',[task.id,req.actor.memberId]);
    return {watching};
  })));
  app.post<{Params:Path}>(prefix+'/:id/discussions',async req=>ok(await tx(pool,db=>commentTask(db,req.actor,idOf(req.params.id),asObject(req.body)))));
  app.delete<{Params:Path}>(prefix+'/:id/discussions/:commentId',async req=>ok(await tx(pool,async db=>{
    const {task,project} = await lockTask(db,req.actor,idOf(req.params.id));
    const commentId = idOf(req.params.commentId);
    const moderator = req.actor.actions.includes('task:delete') && canManage(req.actor,project.manager_id);
    if (!moderator) requireAction(req.actor,'task:edit');
    const removed = await db.query(`UPDATE task_comments SET deleted_at=now()
      WHERE id=$1 AND task_id=$2 AND (member_id=$3 OR $4::boolean) AND deleted_at IS NULL`,
      [commentId,task.id,req.actor.memberId,moderator]);
    if (!removed.rowCount) fail(404,'讨论不存在或没有删除权限');
    await taskEvent(db,req.actor,task.id,'task.comment.remove',{commentId});
    return {id:commentId};
  })));
}

export async function updateTask(db:PoolClient,actor:Actor,id:string,input:Body){
    const {project,task} = await lockTask(db,actor,id);
    return saveTask(db,actor,project,input,task);
}

export async function commentTask(db:PoolClient,actor:Actor,id:string,input:Body){
    requireAction(actor,'task:edit');
    const {task} = await lockTask(db,actor,id);
    const content = text(input.content,'讨论内容',10000);
    const category = text(input.category ?? 'discussion','分类',50);
    const mentions=idsOf(input.mentions??[]);
    const replyTo=readId(input.replyTo);
    const parent=replyTo?(await db.query('SELECT member_id FROM task_comments WHERE id=$1 AND task_id=$2 AND deleted_at IS NULL',[replyTo,task.id])).rows[0]:null;
    if(replyTo&&!parent)fail(404,'原讨论不存在');
    const created = await db.query(`INSERT INTO task_comments(task_id,member_id,category,content,reply_to,mentions)
      VALUES ($1,$2,$3,$4,$5,$6) RETURNING id,member_id AS "memberId",category,content,created_at AS time`,
      [task.id,actor.memberId,category,content,replyTo,mentions]);
    await alertTask(db,actor,task.id,'task.comment',mentions,parent?.member_id);
    const comment = created.rows[0];
    await taskEvent(db,actor,task.id,'task.comment',{commentId:comment.id});
    return {...comment,user:actor.name};
}

export async function claimTask(db:PoolClient,actor:Actor,id:string,input:Body){
  requireAction(actor,'task:edit');
  const {task}=await lockTask(db,actor,id);
  checkVersion(input,task);
  if(task.assigneeId||task.status!=='pending')fail(409,'仅能领取未分配的待办任务');
  await activeMembers(db,[actor.memberId],task.projectId);
  await db.query(`UPDATE tasks SET assignee_id=$1,status='in_progress',version=version+1,updated_at=now() WHERE id=$2`,[actor.memberId,id]);
  await taskEvent(db,actor,id,'task.status_changed',{projectId:task.projectId,previousStatus:task.status,status:'in_progress',
    previousAssigneeId:null,assigneeId:actor.memberId,fields:['assigneeId','status'],claimed:true});
  return findTask(db,actor,id);
}
