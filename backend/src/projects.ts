import { registerInsights } from './project-insights.js';
import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, type ProjectLock, accessArgs, activeMembers, canManage, canSeeProject, canSeeTask,
  checkManager, checkVersion, date, fields, getProject, idsOf, option, priorities, range, readId, text,
} from './project-utils.js';
import { registerTasks } from './tasks.js';
import { activeSpecialistWork } from './admin.js';

const statuses = ['developing','testing','releasing','maintaining','paused','completed'] as const;

export interface ProjectRow {
  favorite: boolean; visitedAt: Date | null;
  id: string; name: string; code: string; description: string; priority: string;
  status: string; managerId: string; manager: string; departmentId: string | null; departmentName: string;
  startDate: string | null; endDate: string | null; members: number; progress: number;
  customFields: Body; version: number; createdAt: Date; updatedAt: Date; budget?: number; canManage: boolean;
}

export async function listProjects(db: DB, actor: Actor, projectId?: string): Promise<ProjectRow[]> {
  requireAction(actor, 'project:view');
  const result = await db.query<ProjectRow>(`
    SELECT p.id,p.name,p.code,p.description,p.priority,p.status,COALESCE(pref.favorite,false) AS favorite,pref.visited_at AS "visitedAt",
      p.manager_id AS "managerId",m.name AS manager,p.department_id AS "departmentId",
      COALESCE(d.name,'') AS "departmentName",p.start_date AS "startDate",p.end_date AS "endDate",
      p.custom_fields AS "customFields",p.version,p.created_at AS "createdAt",p.updated_at AS "updatedAt",
      (SELECT count(*)::int FROM project_members pm WHERE pm.project_id=p.id) AS members,
      COALESCE((SELECT round(avg(t.progress))::int FROM tasks t
        WHERE t.project_id=p.id AND $5::boolean AND ${canSeeTask}),0) AS progress
      ${actor.actions.includes('cost:view') ? ',(p.budget / 10000)::float8 AS budget' : ''}
    FROM projects p JOIN members m ON m.id=p.manager_id LEFT JOIN departments d ON d.id=p.department_id
    LEFT JOIN personal_projects pref ON pref.project_id=p.id AND pref.account_id=$6
    WHERE ${canSeeProject} AND ($4::uuid IS NULL OR p.id=$4)
    ORDER BY p.created_at DESC,p.id`, [...accessArgs(actor), projectId ?? null, actor.actions.includes('task:view'),actor.id]);
  return result.rows.map(p => ({ ...p, canManage: actor.actions.includes('project:edit') && canManage(actor,p.managerId) }));
}

async function detail(db: DB, actor: Actor, id: string) {
  const row = (await listProjects(db,actor,id))[0];
  if (!row) fail(404,'项目不存在或无权访问');
  return row;
}

async function insertMembers(db: PoolClient, projectId: string, ids: string[]) {
  await db.query(`INSERT INTO project_members(project_id,member_id)
    SELECT $1,member FROM unnest($2::uuid[]) member ON CONFLICT DO NOTHING`, [projectId, ids]);
}

export async function saveProject(db: PoolClient, actor: Actor, input: Body, previous?: ProjectLock) {
  if (previous) {
    checkManager(actor, previous);
    checkVersion(input,previous);
    if (input.memberIds !== undefined) fail(400,'请通过项目成员入口修改成员');
  } else {
    requireAction(actor,'project:create');
    requireAction(actor,'project:view');
  }
  const name = text(input.name ?? previous?.name,'项目名称');
  const code = text(input.code ?? previous?.code ?? '','项目编号',64,false);
  if (previous && !code) fail(400,'项目编号不能为空');
  const description = text(input.description ?? previous?.description ?? '','项目描述',20000,false);
  const status = option(input.status ?? previous?.status ?? 'developing',statuses);
  const priority = option(input.priority ?? previous?.priority ?? 'medium',priorities);
  const managerId = idOf(input.managerId ?? previous?.manager_id ?? actor.memberId,'项目负责人');
  const departmentId = input.departmentId === undefined
    ? (previous ? previous.department_id : actor.departmentId) : readId(input.departmentId);
  if (actor.scope === 'department' && (!departmentId || departmentId !== actor.departmentId))
    fail(403,'只能维护本部门的项目');
  if (departmentId && !(await db.query('SELECT 1 FROM departments WHERE id=$1',[departmentId])).rowCount)
    fail(400,'归属部门不存在');
  const { start, end } = range(input,previous);
  const custom = await fields(db,'project',input,previous?.custom_fields);

  // The UI uses 万元. Convert exactly once on input, in decimal arithmetic in PostgreSQL.
  let budget: string | null = null;
  if (input.budget !== undefined) {
    requireAction(actor,'cost:edit');
    if (typeof input.budget !== 'number' || !/^\d{1,11}(\.\d{1,6})?$/.test(String(input.budget)))
      fail(400,'请使用非负数填写预算，单位万元，最多六位小数');
    budget = String(input.budget);
  }
  const members = previous ? [managerId] : [managerId,actor.memberId,...idsOf(input.memberIds ?? [])];
  await activeMembers(db,members);
  const values = [name,code,description,status,priority,managerId,departmentId,start,end,custom,budget];
  const id = previous?.id ?? (await db.query<{id:string}>(`
    INSERT INTO projects(name,code,description,status,priority,manager_id,department_id,
      start_date,end_date,custom_fields,budget,created_by)
    VALUES ($1,COALESCE(NULLIF($2,''),'PRJ-'||to_char(current_date,'YYYY')||'-'||nextval('project_code_sequence')),
      $3,$4,$5,$6,$7,$8,$9,$10,COALESCE($11::numeric*10000,0),$12) RETURNING id`,
    [...values,actor.memberId])).rows[0].id;
  if (previous) {
    await db.query(`UPDATE projects SET name=$1,code=$2,description=$3,status=$4,priority=$5,
      manager_id=$6,department_id=$7,start_date=$8,end_date=$9,custom_fields=$10,
      budget=COALESCE($11::numeric*10000,budget),updated_at=now(),version=version+1 WHERE id=$12`, [...values,id]);
  }
  await insertMembers(db,id,members);
  await audit(db,actor,previous ? 'project.update':'project.create',id,{fields:Object.keys(input),managerId});
  return detail(db,actor,id);
}

async function projectMembers(db: DB, actor: Actor, id: string) {
  await getProject(db, actor,id);
  const result = await db.query(`
    SELECT m.id,m.id AS "memberId",m.name,m.status, (m.id=p.manager_id) AS "isManager",
      count(t.id) FILTER (WHERE t.parent_id IS NULL)::int AS tasks,
      count(t.id) FILTER (WHERE t.parent_id IS NOT NULL AND parent.parent_id IS NULL)::int AS "subTasks",
      count(t.id) FILTER (WHERE parent.parent_id IS NOT NULL)::int AS "miniTasks",count(t.id)::int AS total
    FROM projects p JOIN project_members pm ON p.id=pm.project_id JOIN members m ON m.id=pm.member_id
    LEFT JOIN tasks t ON t.project_id=p.id AND t.assignee_id=m.id AND $5::boolean AND ${canSeeTask}
    LEFT JOIN tasks parent ON parent.id=t.parent_id
    WHERE p.id=$4 AND ${canSeeProject}
    GROUP BY m.id,p.manager_id ORDER BY "isManager" DESC,m.name,m.id`,
    [...accessArgs(actor),id,actor.actions.includes('task:view')]);
  return result.rows;
}

async function removeMember(db: PoolClient, actor: Actor, project: ProjectLock, memberId: string) {
  if (project.manager_id === memberId) fail(409,'移除负责人前请先指定新的项目负责人');
  const unfinished = await db.query(`
    SELECT 1 FROM tasks t WHERE t.project_id=$1 AND t.archived_at IS NULL AND t.status<>'completed'
       AND (t.assignee_id=$2 OR EXISTS (
         SELECT 1 FROM task_participants tp WHERE tp.task_id=t.id AND tp.member_id=$2))
    UNION ALL SELECT 1 FROM milestones WHERE project_id=$1 AND owner_id=$2 AND status<>'completed'
    LIMIT 1`,[project.id,memberId]);
  if (unfinished.rowCount) fail(409,'该成员仍有未完成的任务或里程碑，请先移交');
  const additional = await db.query(`SELECT 1 FROM (${activeSpecialistWork}) w
    WHERE w.project_id=$2 LIMIT 1`,[memberId,project.id]);
  if (additional.rowCount) fail(409,'该成员仍有未结束的测试计划、缺陷或投标工作，请先完成或移交');
  const deleted = await db.query('DELETE FROM project_members WHERE project_id=$1 AND member_id=$2',[project.id,memberId]);
  if (!deleted.rowCount) fail(404,'项目成员不存在');
  await audit(db,actor,'project.member.remove',project.id,{memberId});
  return { memberId };
}

type Path = { id:string; childId:string };
const prefix = '/api/v1/projects';

export async function registerProjects(app: FastifyInstance, pool: Pool) {
  registerInsights(app,pool);
  app.get(prefix,async req => ok((await listProjects(pool,req.actor)).filter(p=>!req.actor.mcpProjects||req.actor.mcpProjects.includes(p.id))));
  app.get<{Params: Path}>(prefix+'/:id', async req => ok(await detail(pool,req.actor,idOf(req.params.id))));
  app.post(prefix, async req => ok(await tx(pool,db=>saveProject(db,req.actor,asObject(req.body)))));
  app.patch<{Params:Path}>(prefix+'/:id',async req => ok(await tx(pool,async db=>{
    const p = await getProject(db,req.actor,req.params.id,true);
    return saveProject(db,req.actor,asObject(req.body),p);
  })));
  app.post<{Params:Path}>(prefix+'/:id/archive',async req=>ok(await tx(pool,async db=>{
    const p = await getProject(db,req.actor,req.params.id,true);
    checkManager(req.actor,p,'project:archive');
    checkVersion(asObject(req.body),p);
    await db.query("UPDATE projects SET archived_at=now(),status='archived',updated_at=now(),version=version+1 WHERE id=$1",[p.id]);
    await audit(db,req.actor,'project.archive',p.id);
    return {id:p.id,archived:true};
  })));
  for (const suffix of ['/members','/members/overview']) {
    app.get<{Params:Path}>(prefix+'/:id'+suffix,async req=>ok(await projectMembers(pool,req.actor,idOf(req.params.id))));
  }
  app.post<{Params:Path}>(prefix+'/:id/members',async req=>ok(await tx(pool,async db=>{
    const p = await getProject(db,req.actor,req.params.id,true);
    checkManager(req.actor,p);
    const memberId = idOf(asObject(req.body).memberId);
    await activeMembers(db,[memberId]);
    await insertMembers(db,p.id,[memberId]);
    await audit(db,req.actor,'project.member.add',p.id,{memberId});
    return {memberId};
  })));
  app.delete<{Params:Path}>(prefix+'/:id/members/:childId',async req=>ok(await tx(pool,async db=>{
    const p = await getProject(db,req.actor,req.params.id,true);
    checkManager(req.actor,p);
    return removeMember(db,req.actor,p,idOf(req.params.childId));
  })));
  registerChildRoutes(app,pool,'milestones');
  registerChildRoutes(app,pool,'versions');
  await registerTasks(app,pool);
}

// The route kind is fixed at registration, never supplied by request parameters.
function registerChildRoutes(app:FastifyInstance,pool:Pool,kind:'milestones'|'versions') {
  const path = prefix+'/:id/'+kind;
  const milestone = kind === 'milestones';
  const table = milestone ? 'milestones' : 'project_versions';
  const columns = `c.id,c.project_id AS "projectId",c.name,c.description,c.version,c.status,
    c.created_at AS "createdAt",c.updated_at AS "updatedAt",` + (milestone
    ? `c.owner_id AS "ownerId",c.start_date AS "startDate",c.end_date AS "endDate",
       (SELECT m.name FROM members m WHERE m.id=c.owner_id) AS owner`
    : 'c.release_date AS "releaseDate"');
  app.get<{Params:Path}>(path,async req=>{
    const p = await getProject(pool,req.actor,req.params.id);
    const result = await pool.query(`SELECT ${columns} FROM ${table} c JOIN projects p ON p.id=c.project_id
      WHERE c.project_id=$4 AND ${canSeeProject} ORDER BY c.created_at DESC,c.id`,[...accessArgs(req.actor),p.id]);
    return ok(result.rows);
  });

  async function save(db: PoolClient,actor:Actor,params:Path,input:Body) {
    const p = await getProject(db,actor,params.id,true);
    checkManager(actor,p);
    const current = params.childId ? (await db.query(`SELECT * FROM ${table}
      WHERE project_id=$1 AND id=$2 FOR UPDATE`,[p.id,idOf(params.childId)])).rows[0] : null;
    if (params.childId && !current) fail(404,'记录不存在');
    if (current) checkVersion(input,current);
    const name = text(input.name ?? current?.name,'名称');
    const description = text(input.description ?? current?.description ?? '','说明',10000,false);
    const status = option(input.status ?? current?.status ?? (milestone ? 'pending' : 'planned'),
      milestone ? ['pending','in_progress','completed'] : ['planned','released']);
    const args: unknown[] = [p.id,name,description,status];
    if (milestone) {
      const {start,end} = range(input,current);
      const owner = readId(input.ownerId === undefined ? current?.owner_id : input.ownerId);
      if (owner) await activeMembers(db,[owner],p.id);
      args.push(start,end,owner);
    } else {
      args.push(date(input.releaseDate === undefined ? current?.release_date : input.releaseDate));
    }
    const changes = milestone ? 'start_date=$5,end_date=$6,owner_id=$7' : 'release_date=$5';
    const names = milestone ? 'start_date,end_date,owner_id' : 'release_date';
    const placeholders = milestone ? '$5,$6,$7' : '$5';
    const result = current
      ? await db.query(`UPDATE ${table} c SET name=$2,description=$3,status=$4,${changes},version=version+1,
          updated_at=now() WHERE project_id=$1 AND id=$${args.length+1} RETURNING ${columns}`,[...args,current.id])
      : await db.query(`INSERT INTO ${table} AS c(project_id,name,description,status,${names}) VALUES
          ($1,$2,$3,$4,${placeholders}) RETURNING ${columns}`,args);
    const row = result.rows[0];
    await audit(db,actor,`project.${kind}.${current ? 'update':'create'}`,row.id,{projectId:p.id});
    return row;
  }
  app.post<{Params:Path}>(path,async req=>ok(await tx(pool,db=>save(db,req.actor,req.params,asObject(req.body)))));
  app.patch<{Params:Path}>(path+'/:childId',async req=>ok(await tx(pool,db=>save(db,req.actor,req.params,asObject(req.body)))));
  app.delete<{Params:Path}>(path+'/:childId',async req=>ok(await tx(pool,async db=>{
    const p = await getProject(db,req.actor,req.params.id,true);
    checkManager(req.actor,p);
    const id=idOf(req.params.childId);
    const deleted = await db.query(`DELETE FROM ${table} WHERE project_id=$1 AND id=$2`,[p.id,id]);
    if (!deleted.rowCount) fail(404,'记录不存在');
    await audit(db,req.actor,`project.${kind}.remove`,id,{projectId:p.id});
    return {id};
  })));
}
