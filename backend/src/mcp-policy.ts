import type { FastifyRequest } from 'fastify';
import type { Pool,PoolClient } from 'pg';
import { type Actor,asObject,audit,fail,idOf,ok,tx } from './platform.js';
import { createTask,updateTask,commentTask,claimTask } from './tasks.js';
import { draftHours,draftWeekly } from './worklogs.js';
import { saveAffair } from './affairs.js';
import type {Body} from './project-utils.js';

const routes:Record<string,string[]>={
  'GET /tasks/:id/development':['task_development'],'GET /projects/:id/work-summary':['work_summary'],
  'POST /tasks/:id/claim':['claim_task'],'POST /member-weekly-reports':['draft_weekly_report'],
  'GET /me':['workspace_overview'],'GET /reports/dashboard':['workspace_overview'],
  'GET /projects':['list_projects'],'GET /projects/:id/members':['project_members'],
  'GET /projects/:id/insights':['project_activity'],'GET /tasks':['list_tasks'],
  'GET /tasks/:id':['get_task'],'GET /search':['search_workspace'],'GET /notifications':['list_notifications'],
  'GET /documents':['search_knowledge','read_document'],'GET /documents/:id/download':['search_knowledge','read_document'],
  'POST /tasks':['create_task'],'PATCH /tasks/:id':['update_task'],'POST /tasks/:id/discussions':['comment_task'],
  'POST /affairs':['create_affair'],'POST /timesheet':['draft_hours'],
  'POST /mcp/preview':['preview_tasks'],'POST /mcp/confirm':['confirm_tasks'],'POST /mcp/execute':['confirm_write']
};
export const restricted=['draft_weekly_report','workspace_overview','list_notifications','create_affair','search_workspace'];
export const tools=[...new Set(Object.values(routes).flat())].filter(t=>t!=='confirm_write');
export const taskFields=['projectId','title','parentId','description','assigneeId','estimatedHours','priority','startDate','endDate','due'];
const fields:Record<string,string[]>={
  claim_task:['version'],draft_weekly_report:['weekStart','summary','nextPlan','risks'],
  create_task:taskFields,update_task:['version','progress','status','priority','startDate','endDate','due'],
  comment_task:['content','mentions','replyTo'],create_affair:['title','description','priority','startDate','endDate'],
  draft_hours:['taskId','workDate','hours','description']
};
export function effective(actor:Actor){
  const names=tools.filter(name=>(!actor.mcpTools||actor.mcpTools.includes(name))&&
    (!actor.mcpProjects||!restricted.includes(name))&&
    (actor.mcpScope==='write'||(!(name in fields)&&!['preview_tasks','confirm_tasks'].includes(name))));
  if(names.some(name=>name in fields))names.push('confirm_write');
  return names;
}
export function checkFields(input:Body,allowed:string[]){
  if(Object.keys(input).some(k=>!allowed.includes(k)))fail(400,'MCP 请求包含不支持的字段');
}
export function allowedProject(actor:Actor,projectId:string){
  if(actor.mcpProjects&&!actor.mcpProjects.includes(projectId))fail(403,'项目不在令牌范围内');
}
export async function authorizeMcp(pool:Pool,actor:Actor,req:FastifyRequest){
  const path=(req.routeOptions.url||'').slice('/api/v1'.length);
  const key=req.method+' '+path;
  if(actor.mustChangePassword)fail(403,'请先修改初始密码');
  if(key==='GET /mcp/access'||key==='POST /mcp/revoke-self')return;
  const enabled=effective(actor);
  const tool=routes[key]?.find(name=>enabled.includes(name));
  if(!tool)fail(403,'MCP 令牌无此权限');
  const params=req.params as Body;
  const query=req.query as Body;
  let projectId:string|undefined;
  if(tool in fields){
    actor.mcpOperation=tool;
    checkFields(asObject(req.body),fields[tool]);
  }
  if(path.startsWith('/projects/'))projectId=idOf(params.id);
  else if(tool==='create_task')projectId=idOf(asObject(req.body).projectId);
  else if(path.startsWith('/tasks/')||tool==='draft_hours'){
    const id=idOf(tool==='draft_hours'?asObject(req.body).taskId:params.id);
    const {rows:[task]}=await pool.query('SELECT project_id FROM tasks WHERE id=$1',[id]);
    if(!task)fail(404,'任务不存在');
    projectId=task.project_id;
  }else if(path==='/documents/:id/download'){
    const {rows:[doc]}=await pool.query('SELECT project_id,filename,size_bytes FROM documents WHERE id=$1',[idOf(params.id)]);
    if(!doc||!doc.project_id||!(/\.(txt|md|markdown|csv|json|log)$/i.test(doc.filename))||doc.size_bytes>524288)
      fail(403,'只允许读取项目内的小型文本');
    projectId=doc.project_id;
  }else if(query.projectId)projectId=idOf(query.projectId);
  if(projectId){
    allowedProject(actor,projectId);
    actor.mcpProject=projectId;
  }
  if(req.method==='GET')await audit(pool,actor,'mcp.read',path);
}

export async function perform(db:PoolClient,actor:Actor,operation:string,input:Body,summary:Body){
  switch(operation){
    case 'claim_task':return claimTask(db,actor,idOf(summary.taskId),input);
    case 'draft_weekly_report':return draftWeekly(db,actor,input);
    case 'create_task':return createTask(db,actor,input);
    case 'update_task':return updateTask(db,actor,idOf(summary.taskId),input);
    case 'comment_task':return commentTask(db,actor,idOf(summary.taskId),input);
    case 'draft_hours':return draftHours(db,actor,input);
    case 'create_affair':return saveAffair(db,actor,input);
    default:fail(400,'无效的审批类型');
  }
}

export async function stageWrite(pool:Pool,req:FastifyRequest){
  const actor=req.actor,operation=actor.mcpOperation!;
  const input=asObject(req.body);
  const summary={taskId:(req.params as Body).id??input.taskId,projectId:actor.mcpProject};
  return tx(pool,async db=>{
    await db.query('DELETE FROM mcp_previews WHERE expires_at<=now()');
    await db.query('SAVEPOINT simulation');
    await perform(db,actor,operation,input,summary);
    await db.query('ROLLBACK TO SAVEPOINT simulation');
    const {rows:[info]}=await db.query(`INSERT INTO mcp_previews(session_id,operation,payload,summary)
      VALUES($1,$2,$3,$4) RETURNING id AS "previewId",expires_at AS "expiresAt"`,
      [actor.mcpId,operation,input,summary]);
    await audit(db,actor,'mcp.preview',info.previewId,{operation});
    return ok({...info,pending:true,message:'待账号本人在工作台 MCP 面板授权，再调用 confirm_write。尚未写入。'});
  });
}
