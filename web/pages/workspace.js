import {btn,checks,select,dialog,today,esc,head,empty,link,panel,input,filters,filter,query,range,state,tasks,affairs,priorities,dictionary,tabs} from '../core.js';

function workList(ctx,list,personal=false) {
  const taskLabels=dictionary(ctx,'task-status',tasks),affairLabels=dictionary(ctx,'affair-status',affairs);
  if (!list.length) return empty(personal?'当前没有事务':'当前没有待办任务');
  return `<div class="padded">${list.map(item=>`<a class="mobile-work-card" href="#/${personal?'my-affairs?id=':'task-detail/'}${esc(item.id)}">
    <div class="mobile-work-card-head"><strong>${esc(item.title)}</strong>${state(item.status,personal?affairLabels:taskLabels)}</div>
    <div class="mobile-work-card-meta">${esc(item.projectName||item.assigneeName)}　·　${esc(priorities[item.priority])}优先级　·　${range(item)}</div></a>`).join('')}</div>`;
}

async function mine(ctx) {
  return Promise.all([
    ctx.can('project:view') && ctx.can('task:view') && ctx.has('tasks')? ctx.api.get('/tasks?scope=mine'):[],
    ctx.can('affair:view') && ctx.has('my-affairs')? ctx.api.get('/affairs?scope=mine'):[]
  ]);
}
export async function dashboard(ctx) {
  const [summary,[assigned,personal]]=await Promise.all([ctx.api.get('/reports/dashboard'),mine(ctx)]);
  const myTasks=assigned.filter(i=>i.status!=='completed');
  const open=personal.filter(i=>i.status!=='done');
  let intro='';
  if(summary.totalProjects===0) {
    const owner=ctx.can('project:create')&&ctx.has('projects');
    const manage=ctx.can('member:create')&&ctx.has('team');
    intro=`<section class="board blank"><h2>${owner?'开始第一个项目':'暂未加入任何项目'}</h2>
      <p>${manage?'在团队管理中创建部门和成员，再将成员加入项目，开始分配任务。':owner?'创建项目后可邀请成员加入并安排工作。':'请联系项目负责人将你加入项目。'}</p>
      <div class="row-actions">${manage?link('team','团队管理','button'):''}${owner?link('projects','项目管理','button primary'):''}</div></section>`;
  }
  const day=today();
  const due=t=>t.due||t.endDate||'9999-12-31';
  myTasks.sort((a,b)=>due(a).localeCompare(due(b)));
  const overdue=myTasks.filter(t=>due(t)<day).length;
  const todayCount=myTasks.filter(t=>due(t)===day).length;
  const rate=summary.totalTasks?Math.round(summary.completedTasks/summary.totalTasks*100):0;
  const projects=summary.delivery.map(p=>`<a class="delivery" href="#/project-detail/${esc(p.id)}">
    <strong>${esc(p.name)}</strong><span>${p.done} / ${p.total}</span>
    <progress aria-label="已完成任务" value="${p.done}" max="${p.total}"></progress></a>`).join('');
  const widgets={summary:'概览指标',personal:'个人工作统计',tasks:'我的待办',projects:'项目进度',affairs:'未完成事务'};
  const menus=Array.from(document.querySelectorAll('#navigation [data-route]'),a=>[a.dataset.route,a.textContent.trim()]).filter(([key])=>key!=='dashboard');
  const layout=summary.layout||{widgets:Object.keys(widgets),columns:2,shortcuts:['tasks','projects','timesheet'].filter(ctx.has)};
  const show=key=>layout.widgets.includes(key);
  ctx.actions['custom-dashboard']=()=>dialog(ctx,'自定义工作台',
    select('columns','内容布局',{'1':'单栏','2':'双栏'},String(layout.columns))+
    checks('widgets','显示模块',Object.entries(widgets),layout.widgets)+checks('shortcuts','常用入口',menus,layout.shortcuts),
    async (v,form)=>{
      const data=new FormData(form);
      await ctx.api.put('/me/dashboard',{columns:Number(v.columns),widgets:data.getAll('widgets'),shortcuts:data.getAll('shortcuts')});
      return '个人工作台已保存';
    });
  const owned=assigned.filter(t=>t.assigneeId===ctx.user.memberId);
  const shortcuts=menus.filter(([key])=>layout.shortcuts.includes(key)).map(([key,label])=>link(key,label,'button')).join('');
  const personalStats=show('personal')&&ctx.has('tasks')&&ctx.can('task:view')?
    `<div class="personal-stats"><strong>我负责的任务</strong><span>已完成 ${owned.filter(t=>t.status==='completed').length} / ${owned.length}</span>
    <span>未完成预计 ${Number(owned.filter(t=>t.status!=='completed').reduce((h,t)=>h+t.estimatedHours,0).toFixed(1))} h</span>
    <span>未完成事务 ${open.length}</span>${link('tasks?scope=watching','我关注的任务')}</div>`:'';
  return head('总览看板',`${ctx.user.name} · ${day} · 星期${'日一二三四五六'[new Date().getDay()]}`,
    (ctx.has('projects')&&ctx.can('project:view')?link('projects?group=stars','我的收藏','button')+link('projects?group=recent','最近访问','button'):'')+
    (ctx.has('notifications')?link('notifications',`通知（${summary.unreadNotifications||0}）`,'button'):'')+
    (ctx.has('approvals')?link('approvals?tab=pending',`待审批（${summary.pendingApprovals||0}）`,'button'):'')+
    (ctx.has('team-schedule')?link('team-schedule','查看排期','button'):'')+btn('custom-dashboard','自定义工作台','','button primary'))+
    intro+(shortcuts?'<nav class="project-shortcuts">'+shortcuts+'</nav>':'')+(show('summary')?`<section class="pulse">
      <div><small>进行中项目</small><strong>${summary.runningProjects}</strong><span>共 ${summary.totalProjects} 个项目</span></div>
      <div><small>任务完成率</small><strong>${summary.totalTasks?rate+'%':'—'}</strong><span>已完成 ${summary.completedTasks} / ${summary.totalTasks}</span></div>
      <div><small>我的待办</small><strong>${myTasks.length}</strong><span>今天截止 ${todayCount} 项</span></div>
      <div><small>我的逾期任务</small><strong class="${overdue?'overdue':''}">${overdue}</strong><span>未设截止日 ${myTasks.filter(t=>!t.due&&!t.endDate).length} 项</span></div>
    </section>`:'')+personalStats+`<div class="desk ${layout.columns===1?'single-desk':''}">
    ${show('tasks')&&ctx.has('tasks')&&ctx.can('task:view')?panel('我的待办 · '+myTasks.length,workList(ctx,myTasks.slice(0,8)),ctx.has('mobile-work')?link('mobile-work','全部待办'):link('tasks','任务看板')):''}
    <div>${show('projects')&&projects?panel('项目进度 · 已完成任务',projects,link('projects','全部项目')):''}
    ${show('affairs')&&ctx.has('my-affairs')&&ctx.can('affair:view')?panel('未完成事务 · '+open.length,workList(ctx,open.slice(0,8),true),link('my-affairs','全部事务')):''}</div></div>`;

}
export async function myWork(ctx) {
  const [assigned,personal]=await mine(ctx);
  const selected=ctx.q.tab || 'all';
  const todo=assigned.filter(item=>item.status!=='completed');
  const open=personal.filter(item=>item.status!=='done');
  const links=[['tasks','任务看板'],['my-affairs','我的事务'],['team-schedule','团队排期']];
  return head('我的工作','汇总我负责的任务和参与的事务')+
    `<div class="mobile-work-actions">${links.filter(([id])=>ctx.has(id)).map(([id,title])=>link(id,title+'  →','mobile-work-action')).join('')}</div>`+
    tabs([['mobile-work','待处理','all'],['mobile-work?tab=tasks','全部任务','tasks'],['mobile-work?tab=affairs','全部事务','affairs']],selected)+
    (selected!=='affairs'&&ctx.has('tasks')?panel('任务',workList(ctx,selected==='tasks'?assigned:todo)):'')+
    (selected!=='tasks'&&ctx.has('my-affairs')?panel('事务',workList(ctx,selected==='affairs'?personal:open,true)):'');
}
export async function search(ctx) {
  const q=ctx.q.q?.trim()||'',type=ctx.q.type||'all';
  const types={all:'全部',project:'项目',task:'任务',affair:'事务',requirement:'需求',document:'文档',knowledge:'知识',announcement:'公告',tender:'标书',mindmap:'脑图'};
  const page=Math.max(1,Number.parseInt(ctx.q.page,10)||1);
  const data=q?await ctx.api.get('/search?'+query({q,type,page})):{results:[],total:0};
  const pages=Math.ceil(data.total/50);
  return head('全局搜索',q?`共 ${data.total} 个结果`:'搜索你有权查看的工作内容')+
    filters(input(q,'输入关键词')+filter('type','类型',types,type),'search')+
    (data.results.length?`<section class="search-results">${data.results.map(i=>`<a class="search-result" href="${esc(i.route)}"><div class="search-result-main"><span class="search-result-type">${esc(types[i.type])}</span><strong>${esc(i.title)}</strong><p>${esc(i.summary)}</p></div><span class="search-result-arrow">→</span></a>`).join('')}</section>`:empty(q?'没有匹配的内容':'输入关键词开始搜索'))+
    (pages>1||page>1?`<nav class="form-actions">${page>1?link(ctx.url({page:page-1}),'上一页','button'):''} 第 ${page} 页，共 ${pages} 页 ${page<pages?link(ctx.url({page:page+1}),'下一页','button'):''}</nav>`:'');
}
