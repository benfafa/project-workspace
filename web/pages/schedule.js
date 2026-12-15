import {
  affairs, btn, checks, customForm, customValues, date, daysAfter, daysBetween, dialog, dictionary,
  empty, esc, exportCsv, field, filter, filters, grid, head, input, iso, levels, link, metrics,
  named, notify, options, panel, priorities, query, range, select, state, tabs, tasks, today
} from '../core.js';

const hours = n => String(Math.round(n*100)/100);
const names = list => named(list.filter(m=>m.status==='active'));
const canCreate = ctx => ctx.can('affair:create') && ctx.can('affair:view');
const newAffair = ctx => canCreate(ctx) ? btn('new-affair','新建事务','','button primary') : '';
const priorityOptions = ctx => dictionary(ctx,'priority',priorities);
const statusOptions = ctx => dictionary(ctx,'affair-status',affairs);
const tenderStatuses={draft:'草稿',preparing:'编制中',submitted:'已递交',won:'中标',lost:'未中标',void:'作废'};
const weeklyStatuses={draft:'草稿',submitted:'已提交',approved:'已通过',rejected:'已驳回'};
const labelsFor=(ctx,i)=>i.level==='tender'?tenderStatuses:i.level==='weekly_report'?weeklyStatuses:
  i.level==='affair'?statusOptions(ctx):dictionary(ctx,'task-status',tasks);
const targetRoute = (ctx,item) => item.level==='tender'?'tenders?tab=tenders&id='+item.id:
  item.level==='weekly_report'?'timesheet?tab='+(item.memberId===ctx.user.memberId?'reports':'team'):
  item.level==='affair' ? 'my-affairs?scope=all&id='+item.id : 'task-detail/'+item.id;
const taskLink = (ctx,id) => ctx.has('tasks') && ctx.can('task:view') && ctx.can('project:view') ? link('task-detail/'+id,'查看任务 →') : '已转为任务';

async function exportVisible(ctx,loadRows,filename,columns,mapRow) {
  const me=await ctx.api.get('/me');
  if(me.user.id!==ctx.user.id || !me.menus.includes(ctx.route))return notify('账号或权限已变化，请刷新页面');
  const rows=await loadRows();
  if(ctx.signal.aborted)return;
  if(!rows.length)return notify('当前没有可导出的记录');
  exportCsv(filename,columns,rows.map(i=>mapRow(i,{me})));
}

function affairEditor(ctx,people,item,day=today()) {
  const memberId = item?.assigneeId || ctx.user.memberId;
  const statuses = Object.entries(statusOptions(ctx)).filter(([key])=>
    !item || Object.keys(affairs).indexOf(key)>=Object.keys(affairs).indexOf(item.status));
  const form=dialog(ctx,item?'编辑事务':'新建事务',
    field('title','事务名称',item?.title,{required:true,attrs:'maxlength="300" autofocus'})+
    grid(date('startDate','开始日期',item?.startDate||day,true),date('endDate','结束日期',item?.endDate||day,true),
      select('status','状态',statuses,item?.status||'todo',true),
      select('priority','优先级',priorityOptions(ctx),item?.priority||'medium',true),
      field('estimatedHours','预计工时（小时）',item?hours(item.estimatedHours):0,{type:'number',attrs:'min="0" max="100000" step="any"'}),
      ctx.can('affair:manage') ? select('assigneeId','负责人',people,memberId,true) : '')+
    checks('participant','参与人',people,item?.participants.map(p=>p.memberId))+
    field('description','说明',item?.description,{type:'textarea',attrs:'maxlength="10000"'})+
    '<p class="subtle">完成后不能再编辑、登记工时或转为任务。</p>',
    async ({participant,...data},form)=>{
      const payload={...data,estimatedHours:Number(data.estimatedHours),
        participants:new FormData(form).getAll('participant').map(memberId=>({memberId}))};
      if(item)await ctx.api.patch('/affairs/'+item.id,{version:item.version,...payload});
      else await ctx.api.post('/affairs',payload);
      return item?'事务已更新':'已创建事务';
    });
  if(!form)return;
  const {startDate,endDate,assigneeId}=form.elements;
  function excludeOwner() {
    for(const check of form.querySelectorAll('[name=participant]')){
      check.disabled=check.value===(assigneeId?.value||memberId);
      if(check.disabled)check.checked=false;
    }
  }
  if(assigneeId)assigneeId.onchange=excludeOwner;
  excludeOwner();
  startDate.onchange=()=>{
    if(!endDate.value||startDate.value>endDate.value)endDate.value=startDate.value;
  };
}

function recordHours(ctx,item) {
  dialog(ctx,'登记事务工时',`<h3>${esc(item.title)}</h3>`+
    grid(date('date','工作日期',today(),true),field('hours','工时（小时）','',{type:'number',required:true,attrs:'step="any" min="0.01" max="24"'}))+
    field('description','备注','',{type:'textarea',attrs:'maxlength="1000"'}),
    async data=>{
      await ctx.api.post('/affairs/'+item.id+'/hours',{...data,hours:Number(data.hours)});
      return '已登记工时';
    },'登记');
}

async function convert(ctx,item) {
  const [projects,rows]=await Promise.all([ctx.api.get('/projects'),ctx.api.get('/tasks')]);
  if(!projects.length)return notify('请先创建或加入项目');
  const form=dialog(ctx,'事务转为任务',`<h3>${esc(item.title)}</h3>`+
    '<p class="subtle">选择项目即可创建任务。继续选择上级任务可创建子任务或小任务。负责人和参与人均须为项目成员，已登记工时将一并转入。转换后原事务只读。</p>'+
    select('projectId','目标项目',[['','请选择项目'],...named(projects)],'',true)+
    select('taskId','上级任务',[])+select('subTaskId','上级子任务',[])+
    customForm(ctx,'task'),
    async ({projectId,taskId,subTaskId},form)=>{
      await ctx.api.post('/affairs/'+item.id+'/convert',{
        version:item.version,projectId,taskId:taskId||undefined,subTaskId:subTaskId||undefined,
        customFields:customValues(ctx,'task',form)
      });
      return '已转为'+(subTaskId?'小任务':taskId?'子任务':'任务');
    },'确认转换');
  if(!form)return;
  const {projectId,taskId,subTaskId}=form.elements;
  const children=id=>named(rows.filter(t=>t.projectId===projectId.value&&t.parentId===id));
  taskId.onchange=()=>{
    subTaskId.disabled=!taskId.value;
    subTaskId.innerHTML=options([['',taskId.value?'不选，创建子任务':'请先选择上级任务'],...children(taskId.value)]);
  };
  projectId.onchange=()=>{
    taskId.disabled=!projectId.value;
    taskId.innerHTML=options([['',projectId.value?'不选，创建任务':'请先选择项目'],...children(null)]);
    taskId.onchange();
  };
  projectId.onchange();
}

function affairCard(ctx,item) {
  const participant=item.participants.some(p=>p.memberId===ctx.user.memberId);
  const mine=item.assigneeId===ctx.user.memberId;
  const editable=item.canEdit && !item.convertedTaskId;
  const loggable=(mine||participant)&&ctx.can('timesheet:edit')&&item.status!=='done';
  const convertable=item.canConvert&&ctx.can('project:view')&&ctx.can('task:view');
  const actions=(editable?btn('edit-affair','编辑',item.id,'link'):'')+
    (loggable?btn('record-hours','登记工时',item.id,'link'):'')+
    (convertable?btn('convert-affair','转为任务',item.id,'link'):'')+
    (item.convertedTaskId?taskLink(ctx,item.convertedTaskId):'');
  const roster=item.participants.map(p=>esc(p.name)+'（'+hours(p.hours)+' 小时）').join('、');
  const focused=ctx.q.id===item.id;
  return `<article class="affair-row${focused?' focused':''}">
    <details ${focused?'open':''}>
      <summary><strong>${esc(item.title)}</strong>
        ${state(item.status,statusOptions(ctx))}${state(item.priority,priorityOptions(ctx))}
        <span class="affair-date">${range(item)}</span>
        <span>${esc(item.assigneeName)}负责${participant?' · 我参与':''}</span>
        <span>${item.convertedTaskId?'工时已转入任务':hours(item.actualHours)+' / '+hours(item.estimatedHours)+' 小时'}</span>
      </summary>
      <div class="affair-body">
        ${item.description?`<p class="detail-desc">${esc(item.description)}</p>`:''}
        <div>负责人　${esc(item.assigneeName)}</div>
        <div>参与人　${roster||'无'}</div>
        <div>预计 ${hours(item.estimatedHours)} 小时${item.convertedTaskId?' · 工时明细已移至任务':' · 已登记 '+hours(item.actualHours)+' 小时'}</div>
      </div>
    </details><div class="row-actions">${actions}</div></article>`;
}

export async function myAffairs(ctx) {
  const {q}=ctx;
  const scope=q.scope==='all'?'all':'mine';
  const load=()=>ctx.api.get('/affairs?scope='+scope);
  const [all,members]=await Promise.all([load(),ctx.api.get('/team/members')]);
  const people=names(members);
  const byId=new Map(all.map(i=>[i.id,i]));
  const matches=item=>(!q.status||q.status===item.status)&&(!q.priority||q.priority===item.priority)&&
    (!q.assigneeId||q.assigneeId===item.assigneeId)&&
    [item.title,item.description,item.assigneeName,...item.participants.map(p=>p.name)].join(' ').toLowerCase().includes((q.q||'').trim().toLowerCase());
  const rows=all.filter(matches);
  Object.assign(ctx.actions,{
    'new-affair':()=>affairEditor(ctx,people),
    'edit-affair':id=>affairEditor(ctx,people,byId.get(id)),
    'record-hours':id=>recordHours(ctx,byId.get(id)),
    'convert-affair':id=>convert(ctx,byId.get(id)),
    'export-affairs':()=>exportVisible(ctx,async()=>(await load()).filter(matches),'事务-'+today()+'.csv',
      ['名称','负责人','参与人','开始日期','结束日期','优先级','状态','预计小时','实际小时','关联任务'],
      (i,fresh)=>({名称:i.title,负责人:i.assigneeName,参与人:i.participants.map(p=>p.name).join('、'),开始日期:i.startDate,结束日期:i.endDate,
        优先级:priorityOptions(fresh)[i.priority],状态:statusOptions(fresh)[i.status],预计小时:hours(i.estimatedHours),实际小时:hours(i.actualHours),关联任务:i.convertedTaskId}))
  });
  if(q.id)ctx.mount=()=>{
    const target=ctx.root.querySelector('.affair-row.focused');
    if(target)target.scrollIntoView({block:'nearest'});
    else notify('当前范围内未找到该事务');
  };
  return head('我的事务','管理临时工作、协作成员和投入工时。',(rows.length?btn('export-affairs','导出 CSV'):'')+newAffair(ctx))+
    tabs([['my-affairs','我负责或参与','mine'],['my-affairs?scope=all','全部可见','all']],scope)+
    filters(input(q.q,'搜索名称、说明或成员')+filter('assigneeId','负责人',[['','全部'],...people],q.assigneeId)+
      filter('status','状态',{'':'全部',...statusOptions(ctx)},q.status)+filter('priority','优先级',{'':'全部',...priorityOptions(ctx)},q.priority)+
      '<input type="hidden" name="id" value="">','my-affairs?scope='+scope)+
    metrics([['待处理',rows.filter(i=>i.status==='todo').length],['进行中',rows.filter(i=>i.status==='progress').length],
      ['已完成',rows.filter(i=>i.status==='done').length],['已登记工时（小时）',hours(rows.reduce((n,i)=>n+i.actualHours,0))]])+
    panel('事务清单 · '+rows.length,rows.length?rows.map(i=>affairCard(ctx,i)).join(''):
      empty(all.length?'没有符合条件的事务':'暂无事务',all.length?'尝试调整筛选条件。':canCreate(ctx)?'新建一条事务，记录项目之外的工作。':''));
}

const weekdays=['周一','周二','周三','周四','周五','周六','周日'];
const views={day:'日',week:'周',month:'月'};
const monday=day=>daysAfter(day,-((new Date(day+'T12:00:00').getDay()+6)%7));
function period(q) {
  const view=Object.hasOwn(views,q.view)?q.view:'week';
  const anchor=/^\d{4}-\d\d-\d\d$/.test(q.date)&&!isNaN(Date.parse(q.date))&&
    new Date(q.date).toISOString().slice(0,10)===q.date?q.date:today();
  const month=anchor.slice(0,7)+'-01';
  const nextMonth=daysAfter(month,32).slice(0,7)+'-01';
  const from=view==='day'?anchor:view==='week'?monday(anchor):monday(month);
  const to=view==='day'?anchor:view==='week'?daysAfter(from,6):daysAfter(monday(daysAfter(nextMonth,-1)),6);
  const dates=Array.from({length:daysBetween(from,to)+1},(_,i)=>daysAfter(from,i));
  const previous=view==='month'?daysAfter(month,-1).slice(0,7)+'-01':daysAfter(anchor,-dates.length);
  const next=view==='month'?nextMonth:daysAfter(anchor,dates.length);
  const title=view==='month'?month.slice(0,4)+' 年 '+Number(month.slice(5,7))+' 月':view==='day'?anchor:from+' 至 '+to;
  return {view,anchor,from,to,dates,previous,next,title};
}

const canDispatch=(ctx,item)=>ctx.can(item.level==='affair'?'affair:manage':'task:dispatch');
const itemPath=item=>(item.level==='affair'?'/affairs/':'/tasks/')+item.id;

async function reschedule(ctx,people,item) {
  const affair=item.level==='affair';
  const editable=canDispatch(ctx,item);
  const members=editable&&!affair ? [['','未分配'],...names(await ctx.api.get('/projects/'+item.projectId+'/members'))] : people;
  dialog(ctx,'调整排期',`<h3>${esc(item.title)}</h3>`+
    grid(date('startDate','开始日期',item.startDate,true),date('endDate','结束日期',item.endDate,true))+
    (editable?select('assigneeId','负责人',members,item.memberId||'',affair):''),
    async data=>{
      const patch={version:item.version,startDate:data.startDate,endDate:data.endDate};
      if(editable)patch.assigneeId=data.assigneeId||null;
      await ctx.api.patch(itemPath(item),patch);
      return '排期已更新';
    });
}

function dragSchedule(ctx,byId,groupBy){
  const root=ctx.root.querySelector('.calendar');
  if(!root)return;
  let dragging=null,highlight=null,busy=false;
  function clear() {
    highlight?.classList.remove('drop-target');
    highlight=null;
  }
  root.ondragstart=e=>{
    const card=e.target.closest('[data-item-id]');
    dragging=card?byId.get(card.dataset.itemId):null;
    if(!dragging?.canEdit||busy){e.preventDefault();return;}
    e.dataTransfer.setData('text/plain',dragging.id);
    e.dataTransfer.effectAllowed='move';
  };
  root.ondragover=e=>{
    const cell=e.target.closest('[data-drop-date]');
    if(cell!==highlight)clear();
    if(!cell||!dragging?.canEdit||busy)return;
    e.preventDefault();
    e.dataTransfer.dropEffect='move';
    cell.classList.add('drop-target');
    highlight=cell;
  };
  root.ondragleave=e=>{if(!highlight?.contains(e.relatedTarget))clear();};
  root.ondragend=()=>{dragging=null;clear();};
  root.ondrop=async e=>{
    e.preventDefault();
    const cell=e.target.closest('[data-drop-date]');
    const item=dragging;
    clear();
    if(!cell||!item?.canEdit||busy||e.dataTransfer.getData('text/plain')!==item.id)return;
    const {dropDate,dropGroup}=cell.dataset;
    const patch={version:item.version,startDate:dropDate,endDate:daysAfter(dropDate,daysBetween(item.startDate,item.endDate))};
    if(dropGroup!=='*'){
      if(groupBy==='project'&&dropGroup!==(item.projectId||''))return notify('只能在原项目内调整日期');
      if(groupBy==='member'&&dropGroup!==(item.memberId||'')){
        if(!canDispatch(ctx,item))return notify('没有改派此工作项的权限');
        if(!dropGroup&&item.level==='affair')return notify('事务必须指定负责人');
        patch.assigneeId=dropGroup||null;
      }
    }
    if(item.startDate===dropDate && patch.assigneeId===undefined)return;
    busy=true;
    try{
      await ctx.api.patch(itemPath(item),patch);
      if(ctx.signal.aborted)return;
      notify(patch.assigneeId===undefined?'已调整日期':'已调整负责人和排期');
      await ctx.refresh();
    }catch(err){
      if(!ctx.signal.aborted)notify(err.message);
    }finally{busy=false;}
  };
}

function calendar(ctx,period,groupBy,groups,labels) {
  const {dates,view,anchor}=period;
  const now=today();
  const isMonth=view==='month';
  function card(item) {
    const affair=item.level==='affair';
    const who=groupBy==='member' ? item.projectName : item.memberName;
    const status=labelsFor(ctx,item)[item.status]||item.status;
    const summary=[levels[item.level],who,status].filter(Boolean).join(' · ');
    const info=[item.title,summary,range(item)].join('\n');
    const title=ctx.has(item.level==='tender'?'tenders':item.level==='weekly_report'?'timesheet':affair?'my-affairs':'tasks')?
      `<a class="item-title" draggable="false" href="#/${esc(targetRoute(ctx,item))}">${esc(item.title)}</a>`:
      `<span class="item-title">${esc(item.title)}</span>`;
    return `<div class="item${affair?' affair':''}${['done','completed'].includes(item.status)?' finished':''}"
        data-item-id="${esc(item.id)}" draggable="${item.canEdit}" title="${esc(info)}">
      ${title}<div class="item-meta"><span>${esc(summary)}</span>
        ${item.canEdit?btn('move-item','调整',item.id,'link'):''}</div>
      </div>`;
  }
  const active=(group,day)=>group.tasks.filter(i=>i.startDate<=day&&day<=i.endDate);
  function cell(day,group,body) {
    const cls='day-cell'+(day===now?' today':'')+(isMonth&&day.slice(0,7)!==anchor.slice(0,7)?' other-month':'');
    return `<div class="${cls}" data-drop-date="${day}" data-drop-group="${esc(group)}">${body}</div>`;
  }
  const dayLink=day=>link(ctx.url({view:'day',date:day}),day.slice(5),'date-label link');
  const rows=[];
  let header='';
  if(isMonth){
    header=weekdays.map(name=>`<div>${name}</div>`).join('');
    for(let offset=0;offset<dates.length;offset+=7){
      rows.push(dates.slice(offset,offset+7).map(day=>cell(day,'*',dayLink(day)+groups.map(group=>{
        const items=active(group,day);
        return !items.length?'':`<div class="schedule-section" data-drop-group="${esc(group.id)}" data-drop-date="${day}">
          <strong>${esc(group.name)}</strong>${items.map(card).join('')}</div>`;
      }).join(''))).join(''));
    }
  }else{
    header=`<div>${groupBy==='member'?'成员':'项目'} · ${groups.length}</div>`+
      dates.map(day=>`<div class="${day===now?'today':''}">${weekdays[daysBetween(monday(day),day)]} ${dayLink(day)}</div>`).join('');
    for(const group of groups){
      rows.push(`<div class="row-label"><strong>${esc(group.name)}</strong><span>${group.tasks.length} 项</span></div>`+
        dates.map(day=>cell(day,group.id,active(group,day).map(card).join(''))).join(''));
    }
  }
  return `<div class="calendar-wrap"><div class="calendar ${view}">
    <div class="calendar-head">${header}</div>
    ${rows.map(row=>`<div class="calendar-row">${row}</div>`).join('')}</div></div>`;
}

export async function schedule(ctx) {
  const {q}=ctx;
  const groupBy=q.groupBy==='project'?'project':'member';
  const window=period(q);
  const {anchor,from,to,view,previous,next,title}=window;
  const load=()=>ctx.api.get('/team-schedule?'+query({from,to,groupBy}));
  const [{groups,unscheduled},members]=await Promise.all([load(),ctx.api.get('/team/members')]);
  const people=names(members);
  const all=groups.flatMap(g=>g.tasks);
  const projects=[...new Map(all.filter(t=>t.projectId).map(t=>[t.projectId,t.projectName]))];
  const labels={...tenderStatuses,...weeklyStatuses,...dictionary(ctx,'task-status',tasks),...statusOptions(ctx)};
  const matches=i=>(!q.memberId||q.memberId===i.memberId)&&(!q.projectId||q.projectId===i.projectId)&&
    (!q.level||q.level===i.level)&&(!q.status||q.status===i.status)&&
    [i.title,i.memberName,i.projectName].join(' ').toLowerCase().includes((q.q||'').trim().toLowerCase());
  const visible=groups.map(g=>({...g,tasks:g.tasks.filter(matches)})).filter(g=>g.tasks.length);
  const rows=visible.flatMap(g=>g.tasks);
  const byId=new Map(rows.map(i=>[i.id,i]));
  if(groupBy==='member'&&!q.memberId&&view!=='month'&&rows.some(i=>i.canEdit&&canDispatch(ctx,i))){
    const known=new Set(visible.map(g=>g.id));
    for(const [id,name] of people)if(!known.has(id))visible.push({id,name,tasks:[]});
  }
  Object.assign(ctx.actions,{
    'new-affair':()=>affairEditor(ctx,people,null,anchor),
    'move-item':id=>reschedule(ctx,people,byId.get(id)),
    'export-schedule':()=>exportVisible(ctx,async()=>(await load()).groups.flatMap(g=>g.tasks).filter(matches),'团队排期-'+from+'.csv',
      ['标题','类型','项目','负责人','开始日期','结束日期','状态','进度'],
      (i,fresh)=>({标题:i.title,类型:levels[i.level],项目:i.projectName,负责人:i.memberName,开始日期:i.startDate,结束日期:i.endDate,
        状态:labelsFor(fresh,i)[i.status],进度:i.progress+'%'}))
  });
  ctx.mount=()=>dragSchedule(ctx,byId,groupBy);
  const toolbar=`<div class="schedule-nav">${link(ctx.url({date:previous}),'上一'+views[view],'button')}
    ${link(ctx.url({date:today()}),'今天','button')}${link(ctx.url({date:next}),'下一'+views[view],'button')}</div>
    <nav class="schedule-tabs">${Object.entries(views).map(([key,label])=>link(ctx.url({view:key}),label,'button'+(view===key?' primary':''))).join('')}</nav>`;
  const statuses=Object.entries(labels).map(([key,label])=>[key,(Object.hasOwn(affairs,key)?'事务':'任务')+' · '+label]);
  const controls=filters(
    `<label class="filter-field"><span>日期</span><input type="date" class="filter" name="date" value="${anchor}"></label>`+
    filter('groupBy','分组',{member:'按成员',project:'按项目'},groupBy)+
    filter('memberId','负责人',[['','全部'],...people],q.memberId)+
    filter('projectId','项目',[['','全部'],...projects],q.projectId)+
    filter('level','类型',{'':'全部',...levels},q.level)+
    filter('status','状态',[['','全部'],...statuses],q.status)+input(q.q,'搜索标题、成员或项目'),
    'team-schedule?'+query({view,date:anchor}));
  const legend=`<div class="legend schedule-legend"><span class="legend-item"><i class="legend-dot"></i>任务</span>
    <span class="legend-item"><i class="legend-dot affair"></i>事务</span>
    <span>本期 ${rows.length} 项${unscheduled?' · 另有 '+unscheduled+' 项未安排日期':''}</span></div>`;
  return head('团队排期','拖到目标日期可调整开始时间并保留原时长。按成员分组时可拖到另一位成员名下改派。',
    (rows.length?btn('export-schedule','导出 CSV'):'')+newAffair(ctx))+
    controls+panel(title,legend+(rows.length||view==='month'?calendar(ctx,window,groupBy,visible,labels):
      empty(all.length?'没有符合条件的排期':'这段时间没有排期',all.length?'请调整筛选条件。':'设置任务日期或新建事务后，工作项会出现在这里。')),toolbar);
}
