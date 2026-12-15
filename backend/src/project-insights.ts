import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { asObject,dateOf,idOf,fail,ok,tx } from './platform.js';
import { accessArgs,canSeeProject,canSeeTask,getProject } from './project-utils.js';

type Path={Params:{id:string}};
export function registerInsights(app:FastifyInstance,pool:Pool){
  const base='/api/v1/projects/:id/';
  for(const mode of ['favorite','visit']){
    app.put<Path>(base+mode,async req=>ok(await tx(pool,async db=>{
      const project=await getProject(db,req.actor,req.params.id,true);
      const favorite=mode==='favorite'?asObject(req.body).favorite:false;
      if(typeof favorite!=='boolean')fail(400,'收藏状态无效');
      const result=await db.query(`INSERT INTO personal_projects(account_id,project_id,favorite,visited_at)
        VALUES($1,$2,$3,CASE WHEN $4 THEN clock_timestamp() END)
        ON CONFLICT(account_id,project_id) DO UPDATE SET
          favorite=CASE WHEN $4 THEN personal_projects.favorite ELSE excluded.favorite END,
          visited_at=COALESCE(excluded.visited_at,personal_projects.visited_at)
        RETURNING favorite,visited_at AS "visitedAt"`,[req.actor.id,project.id,favorite,mode==='visit']);
      return result.rows[0];
    })));
  }
  app.get<Path>(base+'insights',async req=>{
    const actor=req.actor;
    const project=await getProject(pool,actor,req.params.id);
    const args=[...accessArgs(actor),project.id,actor.menus.includes('tasks')&&actor.actions.includes('task:view')];
    const visible=`SELECT t.id,t.title,t.created_at FROM tasks t JOIN projects p ON p.id=t.project_id
      WHERE p.id=$4 AND ${canSeeProject} AND ${canSeeTask} AND $5::boolean`;
    // Return only explicitly selected fields. Never forward audit JSON or comment bodies.
    const q=req.query as Record<string,string>;
    const from=q.from?dateOf(q.from):null,to=q.to?dateOf(q.to):null;
    const page=Number(q.page||1);
    if(!Number.isInteger(page)||page<1||page>1000000||from&&to&&from>to)fail(400,'页码或时间范围无效');
    const kind=q.kind||'';
    if(!['','project','task','discussion','member','file'].includes(kind))fail(400,'动态分类无效');
    const activity=await pool.query(`WITH visible AS (${visible}), events AS (
      SELECT e.id::text AS key,m.id AS who,e.created_at,e.action,m.name AS actor,t.title,t.id AS "taskId",
        e.detail->>'previousProgress' AS before,e.detail->>'progress' AS after,
        e.detail->>'previousStatus' AS "oldStatus",e.detail->>'status' AS status
      FROM task_events e JOIN visible t ON e.task_id=t.id JOIN members m ON m.id=e.actor_id
      UNION ALL
      SELECT e.id::text,m.id,e.created_at,e.action,m.name,subject.name,NULL,NULL,NULL,NULL,NULL
      FROM audit_events e JOIN projects p ON p.id=$4 AND ${canSeeProject}
      JOIN accounts a ON a.id=e.account_id JOIN members m ON m.id=a.member_id
      LEFT JOIN members subject ON subject.id::text=e.detail->>'memberId'
      WHERE e.action LIKE 'project.%' AND (
        (e.target=p.id::text AND e.action IN ('project.create','project.update','project.member.add','project.member.remove'))
        OR (e.detail->>'projectId'=p.id::text AND e.action ~ '^project[.](versions|milestones)[.](create|update|remove)$'))
    ) SELECT created_at AS time,action,actor,title,"taskId",before,after,"oldStatus",status FROM events
      WHERE ($6::date IS NULL OR created_at>=$6) AND ($7::date IS NULL OR created_at<$7::date+1)
      AND ($8::uuid IS NULL OR who=$8)
      AND ($9='' OR CASE WHEN action LIKE 'task.comment%' THEN 'discussion' WHEN action='task.file' THEN 'file'
        WHEN action LIKE 'task.%' THEN 'task' WHEN action LIKE 'project.member.%' THEN 'member' ELSE 'project' END=$9)
      ORDER BY created_at DESC,key DESC LIMIT 31 OFFSET $10`,[...args,from,to,q.actor?idOf(q.actor):null,kind,(page-1)*30]);
    const trend=await pool.query(`WITH visible AS (${visible}), daily AS (
      SELECT t.created_at::date AS day,1 AS added,0 AS finished,0 AS minutes FROM visible t
      WHERE t.created_at>=current_date-13
      UNION ALL
      SELECT e.created_at::date,0,1,0 FROM task_events e JOIN visible t ON t.id=e.task_id
      WHERE e.created_at>=current_date-13 AND e.detail->>'status'='completed'
        AND e.detail->>'previousStatus' IS DISTINCT FROM 'completed'
        AND e.action IN ('task.create','task.status_changed','task.update')
      UNION ALL
      SELECT e.work_date,0,0,e.minutes FROM time_entries e JOIN visible t ON t.id=e.task_id
      WHERE e.work_date BETWEEN current_date-13 AND current_date AND e.status<>'rejected'
        AND ($2<>'self' OR e.member_id=$1)
    ) SELECT current_date-i AS day,COALESCE(sum(added),0)::int AS added,
      COALESCE(sum(finished),0)::int AS finished,COALESCE(sum(minutes),0)::int AS minutes
      FROM generate_series(0,13) i LEFT JOIN daily ON day=current_date-i GROUP BY i ORDER BY i DESC`,args);
    return ok({events:activity.rows.slice(0,30),hasMore:activity.rows.length>30,trend:trend.rows});
  });
}
