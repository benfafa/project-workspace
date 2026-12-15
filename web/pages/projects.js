import {development} from './development.js';
import {timeline,trends} from './insights.js';
import {
  query, fmtDateTime, today, esc, head, btn, link, empty, panel, table, tabs, kv, state, badge, range, filters, input, filter,
  field, grid, select, date, checks, dialog, confirmChange, notify, named, customForm, customValues,
  customRows, projects as statuses, priorities, dictionary, exportCsv
} from '../core.js';
import {registerTaskActions, taskTable, gantt, progress} from './tasks.js';

const detail = id => 'project-detail/'+id;
const projectLabels = ctx => dictionary(ctx, 'project-status', statuses);
const canArchive = (ctx, p) => ctx.can('project:archive') && (ctx.me.scope === 'all' || ctx.user.memberId === p.managerId);
const budget = n => n.toLocaleString('zh-CN',{maximumFractionDigits:6})+' 万元';
const active = list => list.filter(m=>m.status==='active');

async function edit(ctx, p={}) {
  const [people,depts] = await Promise.all([ctx.api.get('/team/members'),ctx.api.get('/departments')]);
  const members = active(people);
  const departments = ctx.me.scope==='department' ? depts.filter(d=>d.id===ctx.user.departmentId) : depts;
  const manager = p.managerId||ctx.user.memberId;
  const choices = named(members);
  if(!members.some(m=>m.id===manager)) choices.push([manager,p.manager||ctx.user.name]);
  const showBudget = ctx.can('cost:edit') && (!p.id || p.budget!==undefined);
  const body = grid(
    field('name','项目名称',p.name,{required:true,attrs:'maxlength="200"'}),
    field('code','项目编号',p.code,{required:!!p.id,placeholder:'留空自动生成',attrs:'maxlength="64"'}),
    select('managerId','项目负责人',choices,manager,true),
    select('departmentId','归属部门',[['','无部门'],...named(departments)],p.id?p.departmentId:ctx.user.departmentId,ctx.me.scope==='department'),
    select('status','项目状态',projectLabels(ctx),p.status||'developing',true),
    select('priority','优先级',dictionary(ctx,'priority',priorities),p.priority||'medium',true),
    date('startDate','开始日期',p.startDate),date('endDate','结束日期',p.endDate)
  )+(showBudget?field('budget','预算（万元）',p.budget,{type:'number',attrs:'min="0" step="0.000001"'}):'')+
    field('description','项目描述',p.description,{type:'textarea',attrs:'maxlength="20000"'})+
    customForm(ctx,'project',p.customFields)+
    (!p.id && members.length>1?checks('memberIds','项目成员（负责人和创建人自动加入）',named(members.filter(m=>m.id!==ctx.user.memberId))):'');
  return dialog(ctx,p.id?'编辑项目':'新建项目',body,async (v,form)=>{
    const data = {name:v.name,code:v.code,managerId:v.managerId,departmentId:v.departmentId,
      status:v.status,priority:v.priority,startDate:v.startDate,endDate:v.endDate,
      description:v.description,customFields:customValues(ctx,'project',form)};
    if(showBudget && v.budget!=='') data.budget=Number(v.budget);
    if(p.id) await ctx.api.patch('/projects/'+p.id,{...data,version:p.version});
    else await ctx.api.post('/projects',{...data,memberIds:new FormData(form).getAll('memberIds')});
    return p.id?'项目已更新':'项目已创建';
  });
}

const bookmark=p=>btn('favorite-project',p.favorite?'★ 已收藏':'☆ 收藏',p.id,'button bookmark');
function registerProjects(ctx,rows) {
  const find = id=>rows.find(p=>p.id===id);
  Object.assign(ctx.actions,{
    'favorite-project':async id=>{
      await ctx.api.put('/projects/'+id+'/favorite',{favorite:!find(id).favorite});
      await ctx.refresh();
    },
    'new-project':()=>edit(ctx),
    'edit-project':id=>edit(ctx,find(id)),
    'archive-project':id=>{
      const p=find(id);
      return confirmChange(ctx,'归档项目',`归档后「${p.name}」及其任务将从工作台移除，无法继续修改。确认归档？`,async ()=>{
        await ctx.api.post('/projects/'+id+'/archive',{version:p.version});
        if(ctx.route==='project-detail') ctx.go('projects');
        return '项目已归档';
      });
    }
  });
}

export async function projects(ctx) {
  if(!ctx.can('project:view')) return empty('没有查看项目的权限');
  const rows=await ctx.api.get('/projects');
  registerProjects(ctx,rows);
  const labels=projectLabels(ctx), priority=dictionary(ctx,'priority',priorities);
  const {q='',status,managerId,view,group='all'}=ctx.q;
  const shortcuts='<nav class="project-shortcuts">'+[['all','全部项目'],['stars','我的收藏'],['recent','最近访问']].map(([key,name])=>
    link(ctx.url({group:key==='all'?null:key}),name,'button'+(group===key?' active':''))).join('')+'</nav>';
  const recent=p=>group==='recent'?`<small class="subtle">上次访问 ${esc(fmtDateTime(p.visitedAt))}</small>`:'';
  const choose=list=>group==='stars'?list.filter(p=>p.favorite):group==='recent'?
    list.filter(p=>p.visitedAt).sort((a,b)=>b.visitedAt.localeCompare(a.visitedAt)):list;
  const matching=list=>choose(list).filter(p=>(!status||p.status===status)&&(!managerId||p.managerId===managerId)&&
    [p.name,p.code,p.manager,p.departmentName].some(v=>v?.toLowerCase().includes(q.trim().toLowerCase())));
  const matches=matching(rows);
  const create=ctx.can('project:create')?btn('new-project','新建项目','','button primary'):'';
  const title=head('项目管理',`共 ${rows.length} 个项目，${rows.filter(p=>p.status==='completed').length} 个已完成`,create);
  if(!rows.length) return title+empty('还没有项目',create?'新建项目，填写负责人和起止日期，然后添加项目成员。':'请联系项目负责人将你加入项目。');
  ctx.actions['export-projects']=async()=>{
    const me=await ctx.api.get('/me');
    if(!me.menus.includes('projects')||!me.actions.includes('project:view')||me.user.id!==ctx.user.id) {
      await ctx.refresh();
      return;
    }
    const visible=matching(await ctx.api.get('/projects'));
    if(!visible.length)return notify('当前没有可导出的项目。');
    exportCsv('项目清单.csv',[
      {key:'code',label:'项目编号'},{key:'name',label:'名称'},{key:'manager',label:'负责人'},{key:'departmentName',label:'部门'},
      {label:'状态',get:p=>labels[p.status]||statuses[p.status]},{label:'优先级',get:p=>priority[p.priority]||priorities[p.priority]},
      {key:'startDate',label:'开始日期'},{key:'endDate',label:'结束日期'},{key:'progress',label:'进度（%）'},
      {key:'members',label:'成员数'},...(me.actions.includes('cost:view')?[{key:'budget',label:'预算（万元）'}]:[])
    ],visible);
  };
  const navigation=tabs([[ctx.url({view:null}),'项目列表','list'],[ctx.url({view:'cards'}),'项目卡片','cards'],[ctx.url({view:'gantt'}),'甘特图','gantt']],view||'list');
  const filterForm=filters(input(q,'名称、编号、负责人或部门')+
    filter('status','状态',{'':'全部状态',...labels},status)+
    filter('managerId','负责人',{'':'全部负责人',...Object.fromEntries(rows.map(p=>[p.managerId,p.manager]))},managerId),
    'projects'+(['cards','gantt'].includes(view)?'?view='+view:''));
  const cards=()=>matches.length?`<div class="project-cards">${matches.map(p=>`
    <article>
      <header><span>${esc(p.code)}</span>${bookmark(p)}${state(p.status,labels)}</header>
      <h2>${link(detail(p.id),p.name)}</h2>${recent(p)}
      <p>${esc(p.manager)} 负责 · ${esc(p.members)} 人 · ${esc(priority[p.priority]||p.priority)}优先级</p>
      ${ctx.has('tasks')&&ctx.can('task:view')?`<div class="card-progress">任务平均进度 ${progress(p)}</div>`:''}
      <footer><span>${range(p)}</span>${p.canManage?btn('edit-project','编辑',p.id,'link'):''}</footer>
    </article>`).join('')}</div>`:empty('没有匹配的项目','请调整筛选条件。');
  const content=view==='cards'?cards():view==='gantt'?gantt(ctx,matches,true):table(['项目名称','负责人','状态','优先级','进度','起止日期','成员','操作'],
    matches.map(p=>[
      link(detail(p.id),p.name)+`<div class="subtle">${esc(p.code)}</div>${recent(p)}`,
      esc(p.manager),state(p.status,labels),state(p.priority,priority),progress(p),range(p),esc(p.members),
      `<div class="row-actions">${bookmark(p)}${link(detail(p.id),'详情')}${p.canManage?btn('edit-project','编辑',p.id,'link'):''}</div>`
    ]),empty('没有匹配的项目','请调整筛选条件。'));
  return title+navigation+shortcuts+filterForm+panel((view==='gantt'?'项目甘特图':view==='cards'?'项目卡片':'项目清单')+' · '+matches.length,content,
    matches.length?btn('export-projects','导出 CSV'):'');
}

function memberPanel(ctx,p,members) {
  const path='/projects/'+p.id+'/members';
  ctx.actions['add-project-member']=async()=>{
    const current=new Set(members.map(m=>m.memberId));
    const people=active(await ctx.api.get('/team/members')).filter(m=>!current.has(m.id));
    if(!people.length) return notify('暂无更多可选成员，请先在团队管理中添加成员。');
    return dialog(ctx,'添加项目成员',select('memberId','成员',people.map(m=>[m.id,m.name+(m.departmentName?' · '+m.departmentName:'')]),'',true),
      async v=>{await ctx.api.post(path,v);return '成员已加入项目';},'添加');
  };
  ctx.actions['remove-project-member']=id=>{
    const m=members.find(m=>m.memberId===id);
    return confirmChange(ctx,'移除项目成员',`确认将「${m.name}」从项目中移除？`,async()=>{
      await ctx.api.del(path+'/'+id); return '成员已移除';
    });
  };
  const content=table(['成员','项目角色','任务','子任务','小任务','合计','操作'],members.map(m=>[
    esc(m.name)+(m.status==='left'?badge('已离职'):''),
    m.isManager?badge('负责人','processing'):'成员',esc(m.tasks),esc(m.subTasks),esc(m.miniTasks),esc(m.total),
    p.canManage&&!m.isManager?btn('remove-project-member','移除',m.memberId,'link danger'):'—'
  ]));
  return panel('项目成员 · '+members.length,content,p.canManage?btn('add-project-member','添加成员','','button primary'):'');
}

async function childPanel(ctx,p,members,kind) {
  const milestone=kind==='milestones',label=milestone?'里程碑':'版本';
  const choices=milestone?{pending:'待开始',in_progress:'进行中',completed:'已完成'}:{planned:'计划中',released:'已发布'};
  const path='/projects/'+p.id+'/'+kind;
  const rows=await ctx.api.get(path);
  ctx.actions['edit-'+kind]=id=>{
    const row=rows.find(r=>r.id===id)||{};
    const body=grid(field('name',label+'名称',row.name,{required:true}),select('status','状态',choices,row.status,true),
      ...(milestone?[date('startDate','开始日期',row.startDate),date('endDate','结束日期',row.endDate),
        select('ownerId','负责人',[['','未指定'],...named(active(members))],row.ownerId)]:[date('releaseDate','发布日期',row.releaseDate)]))+
      field('description','说明',row.description,{type:'textarea',attrs:'maxlength="10000"'});
    return dialog(ctx,(id?'编辑':'新建')+label,body,async v=>{
      if(id) await ctx.api.patch(path+'/'+id,{...v,version:row.version});
      else await ctx.api.post(path,v);
      return label+'已保存';
    });
  };
  ctx.actions['delete-'+kind]=id=>confirmChange(ctx,'删除'+label,`确认删除「${rows.find(r=>r.id===id).name}」？`,async()=>{
    await ctx.api.del(path+'/'+id); return label+'已删除';
  });
  const content=table(['名称','状态',...(milestone?['负责人','起止日期']:['发布日期']),'说明',...(p.canManage?['操作']:[])],
    rows.map(r=>[esc(r.name),state(r.status,choices),...(milestone?[esc(r.owner||'—'),range(r)]:[esc(r.releaseDate||'—')]),
      esc(r.description||'—'),...(p.canManage?[`<div class="row-actions">${btn('edit-'+kind,'编辑',r.id,'link')}${btn('delete-'+kind,'删除',r.id,'link danger')}</div>`]:[])
    ]),empty('暂无'+label));
  return panel(label+' · '+rows.length,content,p.canManage?btn('edit-'+kind,'新建'+label,'','button primary'):'');
}

function projectPulse(p,rows,milestones,canViewTasks){
  const date=today();
  const open=rows.filter(t=>t.status!=='completed');
  const late=open.filter(t=>(t.due||t.endDate||'9999-12-31')<date);
  const hours=n=>Number(n.toFixed(1));
  const done=rows.length-open.length;
  const sum=key=>hours(rows.reduce((n,t)=>n+Number(t[key]||0),0));
  const summary=canViewTasks?`<section class="pulse project-pulse">
    <div><small>任务完成率</small><strong>${rows.length?Math.round(done/rows.length*100)+'%':'—'}</strong><span>完成 ${done} / ${rows.length} 项</span></div>
    <div><small>未完成任务</small><strong>${open.length}</strong><span>待审核 ${open.filter(t=>['submitted','reviewing'].includes(t.status)).length} 项</span></div>
    <div><small>逾期任务</small><strong class="${late.length?'overdue':''}">${late.length}</strong><span>今天截止 ${open.filter(t=>(t.due||t.endDate)===date).length} 项</span></div>
    <div><small>已填报工时（含草稿）</small><strong>${sum('actualHours')} h</strong><span>预计 ${sum('estimatedHours')} h</span></div>
  </section>`:'';
  const workload=new Map();
  for(const t of open){
    const key=t.assigneeId||'unassigned';
    const row=workload.get(key)||{name:t.assignee||'未分配',count:0,hours:0};
    row.count++;
    row.hours+=Number(t.estimatedHours||0);
    workload.set(key,row);
  }
  const loads=[...workload.values()].sort((a,b)=>b.hours-a.hours||b.count-a.count);
  const loadPanel=canViewTasks?panel('未完成任务 · 预计工时'+(loads.length>6?'（前 6 位）':''),loads.length?loads.slice(0,6).map(r=>`
    <div class="delivery"><strong>${esc(r.name)}</strong><span>${r.count} 项 · ${hours(r.hours)} h</span>
    <progress aria-label="${esc(r.name)}的预计工时" max="${loads[0].hours||1}" value="${r.hours}"></progress></div>`).join(''):empty('暂无未完成任务'),
    link(detail(p.id)+'?tab=tasks','查看任务')):'';
  const sorted=milestones.sort((a,b)=>(a.endDate||'9999').localeCompare(b.endDate||'9999'));
  const focus=[...sorted.filter(m=>m.status!=='completed'),...sorted.filter(m=>m.status==='completed').reverse()];
  const timeline=panel('交付里程碑'+(focus.length>5?'（展示 5 项）':''),focus.length?focus.slice(0,5).map(m=>`
    <div class="project-step"><div><strong>${esc(m.name)}</strong>
    <small>${esc(m.owner||'未分配')} · ${esc(m.endDate||'未设截止日')}</small></div>
    ${state(m.status,{pending:'待开始',in_progress:'进行中',completed:'已完成'})}</div>`).join(''):empty('暂未设置里程碑'),
    link(detail(p.id)+'?tab=milestones','查看全部'));
  return summary+`<div class="desk project-focus">${loadPanel}${timeline}</div>`;
}

export async function projectDetail(ctx) {
  if(!ctx.can('project:view'))return empty('没有查看项目的权限');
  if(!ctx.id)return empty('缺少项目编号','',link('projects','返回项目管理'));
  const path='/projects/'+encodeURIComponent(ctx.id);
  const [p,members]=await Promise.all([ctx.api.get(path),ctx.api.get(path+'/members')]);
  await ctx.api.put(path+'/visit',{});
  registerProjects(ctx,[p]);
  const canViewTasks=ctx.has('tasks')&&ctx.can('task:view');
  const choices={overview:'项目概览',...(canViewTasks?{tasks:'任务清单',gantt:'甘特图',trends:'数据趋势'}:{}),activity:'活动时间线',...(p.canManage||(canViewTasks&&(ctx.can('timesheet:view')||ctx.can('timesheet:edit')))?{development:'研发协作'}:{}),members:'项目成员',milestones:'里程碑',versions:'版本'};
  const current=Object.hasOwn(choices,ctx.q.tab)?ctx.q.tab:'overview';
  const nav=tabs(Object.entries(choices).map(([key,label])=>[detail(p.id)+'?tab='+key,label,key]),current);
  const actions=bookmark(p)+link('projects','返回列表','button')+
    (ctx.has('requirements')&&ctx.can('requirement:view')?link('requirements?projectId='+p.id,'项目需求','button'):'')+
    (ctx.has('testing')&&ctx.can('qa:view')?link('testing?projectId='+p.id,'项目测试','button'):'')+
    (ctx.has('documents')&&ctx.can('document:view')?link('documents?projectId='+p.id,'项目文档','button'):'')+
    (canArchive(ctx,p)?btn('archive-project','归档',p.id,'button danger'):'')+
    (p.canManage?btn('edit-project','编辑项目',p.id,'button primary'):'');
  const title=head(p.name,p.code+'　·　'+p.manager+' 负责　·　'+(projectLabels(ctx)[p.status]||statuses[p.status]),actions);
  let content;
  if(current==='activity'||current==='trends'){
    const data=await ctx.api.get(path+'/insights?'+query(current==='activity'?ctx.q:{}));
    content=current==='activity'?timeline(ctx,data,members):trends(data.trend);
  }
  else if(current==='development') content=await development(ctx,p);
  else if(current==='members') content=memberPanel(ctx,p,members);
  else if(current==='versions'||current==='milestones') content=await childPanel(ctx,p,members,current);
  else {
    const [rows,milestones]=await Promise.all([
      canViewTasks?ctx.api.get('/tasks?projectId='+p.id):[],
      current==='overview'?ctx.api.get(path+'/milestones'):[]
    ]);
    registerTaskActions(ctx,rows,[p]);
    const taskActions=link('tasks?projectId='+p.id,'查看看板')+
      (ctx.can('task:create')?btn('new-task','新建任务',p.id,'button primary'):'');
    if(current==='gantt') content=panel('任务甘特图',gantt(ctx,rows),taskActions);
    else if(current==='tasks') content=panel('任务清单 · '+rows.length,taskTable(ctx,rows),taskActions);
    else {
      content=projectPulse(p,rows,milestones,canViewTasks)+panel('项目信息',kv([
        ['负责人',p.manager],['归属部门',p.departmentName||'—'],['项目成员',members.length+' 人'],
        ['优先级',dictionary(ctx,'priority',priorities)[p.priority]||priorities[p.priority]],
        ['开始日期',p.startDate],['结束日期',p.endDate],
        ...(canViewTasks?[['任务平均进度',p.progress+'%'],['完成任务',rows.filter(t=>t.status==='completed').length+' / '+rows.length]]:[]),
        ...(p.budget!==undefined&&ctx.can('cost:view')?[['预算',budget(p.budget)]]:[]),...customRows(ctx,'project',p.customFields)
      ])+`<div class="detail-desc padded">${esc(p.description||'暂无项目描述')}</div>`,link(detail(p.id)+'?tab=members','管理成员'))+
      (canViewTasks?panel('最近创建的任务',taskTable(ctx,rows.slice(0,5)),taskActions):'');
    }
  }
  return title+nav+content;
}
