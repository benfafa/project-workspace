import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type Actor, asObject, dateOf, fail, idOf, ok } from './platform.js';
import { listAffairs } from './affairs.js';
import { listTenders, listMindmaps } from './tenders.js';
import { listTasks } from './tasks.js';
import { listProjects } from './projects.js';
import { listRequirements } from './requirements.js';
import { listDocuments } from './documents.js';
import { listAnnouncements, listKnowledge } from './content.js';
import { countPendingApprovals, listWeeklyReports } from './worklogs.js';
import { countUnreadNotifications } from './notifications.js';
import { option } from './project-utils.js';

type Query=Record<string,string|undefined>;

// Read only modules the current user can actually see. Each list applies the
// same row filter as its detail endpoint, including archived projects.
async function visible(db:Pool,user:Actor,kind='all'){
  const can=(key:string)=>user.actions.includes(key);
  const [projects,tasks,affairs,requirements,documents,knowledge,announcements,weeklyReports]=await Promise.all([
    (kind==='dashboard'||kind==='project'||kind==='all')&&can('project:view')?listProjects(db,user):[],
    (kind==='dashboard'||kind==='task'||kind==='schedule'||kind==='all')&&can('task:view')&&can('project:view')?listTasks(db,user):[],
    (kind==='dashboard'||kind==='affair'||kind==='schedule'||kind==='all')&&can('affair:view')?listAffairs(db,user):[],
    (kind==='requirement'||kind==='all')&&can('requirement:view')&&can('project:view')?listRequirements(db,user):[],
    (kind==='document'||kind==='all')&&can('document:view')?listDocuments(db,user):[],
    (kind==='knowledge'||kind==='all')&&can('knowledge:view')?listKnowledge(db,user):[],
    (kind==='announcement'||kind==='all')&&can('announcement:view')?listAnnouncements(db,user):[],
    (kind==='schedule')&&can('report:view')?listWeeklyReports(db,user):[]
  ]);
  return {projects,tasks,affairs,requirements,documents,knowledge,announcements,weeklyReports};
}

interface Entry {
  id:string; title:string; level:string; taskId:string|null; subTaskId:string|null;
  memberId:string|null; memberName:string; projectId:string|null; projectName:string;
  startDate:string|null; endDate:string|null; status:string; priority:string; progress:number;
  version:number; canEdit:boolean;
}

async function schedule(pool:Pool,user:Actor,q:Query){
  const groupBy=option(q.groupBy||'member',['member','project']);
  const from=dateOf(q.from),to=dateOf(q.to);
  if(to<from || Date.parse(to)-Date.parse(from)>366*86400000) fail(400,'请选择一年内的有效排期区间');
  const {tasks,affairs,weeklyReports}=await visible(pool,user,'schedule');
  const tenders=user.menus.includes('tenders')&&user.actions.includes('project:view')&&user.actions.includes('tender:view')?await listTenders(pool,user):[];
  const groups=new Map<string,{id:string,name:string,tasks:Entry[]}>();
  let unscheduled=0;
  function add(entry:Entry) {
    const start=entry.startDate??entry.endDate,end=entry.endDate??entry.startDate;
    if(!start||!end){unscheduled++;return;}
    if(start>to||end<from)return;
    const member=groupBy==='member';
    const id=(member?entry.memberId:entry.projectId)||'';
    const name=member?entry.memberName||'未分配':entry.projectName||'未关联项目';
    if(!groups.has(id))groups.set(id,{id,name,tasks:[]});
    groups.get(id)!.tasks.push({...entry,startDate:start,endDate:end});
  }
  for(const t of tasks)add({
    id:t.id, title:t.title, level:t.level, taskId:t.taskId, subTaskId:t.subTaskId,
    memberId:t.assigneeId, memberName:t.assignee||'',projectId:t.projectId,projectName:t.projectName,
    startDate:t.startDate,endDate:t.endDate,status:t.status,priority:t.priority,progress:t.progress,version:t.version,canEdit:t.canEdit
  });
  for(const a of affairs)if(!a.convertedTaskId)add({
    id:a.id, title:a.title, level:'affair',taskId:null,subTaskId:null,
    memberId:a.assigneeId,memberName:a.assigneeName,projectId:null,projectName:'',
    startDate:a.startDate,endDate:a.endDate,status:a.status,priority:a.priority,
    progress:a.status==='done'?100:0,version:a.version,canEdit:a.canEdit
  });
  for(const t of tenders)if(t.status!=='void')add({
    id:t.id,title:t.title,level:'tender',taskId:null,subTaskId:null,memberId:t.ownerId,memberName:t.ownerName,
    projectId:t.projectId,projectName:t.projectName,startDate:t.startDate,endDate:t.endDate,status:t.status,
    priority:'medium',progress:['won','lost'].includes(t.status)?100:t.status==='submitted'?80:t.status==='preparing'?40:0,
    version:t.version,canEdit:false
  });
  for(const w of weeklyReports)add({
    id:w.id, title:`周报（${w.weekStart}）`, level:'weekly_report', taskId:null, subTaskId:null,
    memberId:w.memberId, memberName:w.memberName, projectId:null, projectName:'',
    startDate:w.weekStart, endDate:w.weekEnd, status:w.status, priority:'medium',
    progress:w.status==='approved'?100:w.status==='submitted'?70:30, version:w.version, canEdit:false
  });
  const rows=Array.from(groups.values()).sort((a,b)=>a.name.localeCompare(b.name,'zh-CN'));
  for(const group of rows)group.tasks.sort((a,b)=>a.startDate!.localeCompare(b.startDate!)||a.id.localeCompare(b.id));
  return {groups:rows,unscheduled};
}

export async function registerQueries(app:FastifyInstance,pool:Pool) {
  app.get('/api/v1/team-schedule',async req=>ok(await schedule(pool,req.actor,req.query as Query)));
  app.put('/api/v1/me/dashboard',async req=>{
    const {widgets,shortcuts,columns}=asObject(req.body);
    const valid=(items:unknown,allowed:string[])=>Array.isArray(items)&&items.length<=allowed.length&&
      items.every(v=>typeof v==='string'&&allowed.includes(v))&&new Set(items).size===items.length;
    if(!valid(widgets,['summary','personal','tasks','projects','affairs'])||!valid(shortcuts,req.actor.menus)
      ||![1,2].includes(Number(columns)))fail(400,'工作台配置无效');
    const layout={widgets,shortcuts,columns:Number(columns)};
    await pool.query('INSERT INTO dashboard_preferences(account_id,layout) VALUES($1,$2) ON CONFLICT(account_id) DO UPDATE SET layout=excluded.layout',[req.actor.id,layout]);
    return ok(layout);
  });
  app.get('/api/v1/reports/dashboard',async req=>{
    const [{projects,tasks,affairs}, unreadNotifications, pendingApprovals]=await Promise.all([
      visible(pool,req.actor,'dashboard'),
      countUnreadNotifications(pool,req.actor.memberId),
      countPendingApprovals(pool,req.actor.memberId)
    ]);
    const layout=(await pool.query('SELECT layout FROM dashboard_preferences WHERE account_id=$1',[req.actor.id])).rows[0]?.layout??null;
    const counts=new Map<string,{total:number,done:number}>();
    for(const task of tasks){
      const row=counts.get(task.projectId)??{total:0,done:0};
      row.total++;
      if(task.status==='completed')row.done++;
      counts.set(task.projectId,row);
    }
    const delivery=req.actor.menus.includes('projects')&&req.actor.menus.includes('tasks')
      ?projects.filter(p=>counts.has(p.id)).map(p=>({id:p.id,name:p.name,...counts.get(p.id)!}))
        .sort((a,b)=>(b.total-b.done)-(a.total-a.done)).slice(0,5):[];
    return ok({
      layout,delivery,
      totalProjects:projects.length,totalTasks:tasks.length,
      completedTasks:tasks.filter(t=>t.status==='completed').length,
      runningProjects:projects.filter(p=>!['archived','paused','completed'].includes(p.status)).length,
      myTasks:tasks.filter(t=>t.assigneeId===req.actor.memberId&&t.status!=='completed').length,
      openAffairs:affairs.filter(a=>a.assigneeId===req.actor.memberId&&a.status!=='done').length,
      unreadNotifications,
      pendingApprovals
    });
  });
  app.get('/api/v1/search',async req=>{
    const q=req.query as Query;
    const term=String(q.q||'').trim().toLowerCase();
    if(!term)return ok({results:[],total:0});
    if(term.length>200)fail(400,'搜索内容过长');
    const type=option(q.type||'all',['project','task','affair','requirement','document','knowledge','announcement','tender','mindmap','all']);
    const project=q.projectId?idOf(q.projectId):null;
    const limit=Number(q.limit||50),page=Number(q.page||1);
    if(!Number.isInteger(limit)||limit<1||limit>100||!Number.isSafeInteger(page)||page<1)fail(400,'分页参数错误');
    const {projects,tasks,affairs,requirements,documents,knowledge,announcements}=await visible(pool,req.actor,type);
    const include=(key:string)=>req.actor.menus.includes('tenders') && (type==='all'||type===key) &&
      req.actor.actions.includes('project:view')&&req.actor.actions.includes(key+':view');
    const tenders=include('tender')?await listTenders(pool,req.actor):[];
    const maps=include('mindmap')?await listMindmaps(pool,req.actor):[];
    const candidates=[
      ...tenders.map(t=>({id:t.id,type:'tender',title:t.title,summary:[t.code,t.projectName,t.ownerName].join(' '),projectId:t.projectId,route:'#/tenders?tab=tenders&id='+t.id})),
      ...maps.map(m=>({id:m.id,type:'mindmap',title:m.title,summary:[m.projectName,m.description].join(' '),projectId:m.projectId,route:'#/tenders?tab=maps&id='+m.id})),
      ...projects.map(p=>({id:p.id,type:'project',title:p.name,summary:[p.code,p.manager,p.description].join(' '),projectId:p.id,route:'#/project-detail/'+p.id})),
      ...tasks.map(t=>({id:t.id,type:'task',title:t.title,summary:[t.projectName,t.assignee,t.description].join(' '),projectId:t.projectId,route:'#/task-detail/'+t.id})),
      ...affairs.map(a=>({id:a.id,type:'affair',title:a.title,summary:[a.assigneeName,a.description].join(' '),projectId:null,route:'#/my-affairs?scope=all&id='+a.id})),
      ...requirements.map(r=>({id:r.id,type:'requirement',title:r.title,summary:[r.code,r.projectName,r.proposerName,r.description].join(' '),projectId:r.projectId,route:'#/requirements?id='+r.id})),
      ...documents.map(d=>({id:d.id,type:'document',title:d.title,summary:[d.filename,d.projectName,d.category,d.description].join(' '),projectId:d.projectId,route:'#/documents?id='+d.id})),
      ...knowledge.map(k=>({id:k.id,type:'knowledge',title:k.title,summary:[k.category,k.authorName,k.content].join(' '),projectId:k.projectId,route:'#/knowledge?id='+k.id})),
      ...announcements.map(a=>({id:a.id,type:'announcement',title:a.title,summary:[a.authorName,a.projectName,a.content].join(' '),projectId:a.projectId,route:'#/announcements?id='+a.id}))
    ];
    const matches=candidates.filter(r=>(!project||r.projectId===project)&&(r.title+' '+r.summary).toLowerCase().includes(term));
    return ok({results:matches.slice((page-1)*limit,page*limit).map(r=>({...r,summary:r.summary.slice(0,220)})),total:matches.length});
  });
}
