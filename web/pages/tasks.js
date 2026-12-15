import {
  esc, head, empty, panel, btn, link, table, tabs, kv, badge, state, range, input, filters, filter,
  field, select, grid, date, checks, named, customForm, customValues, customRows, dialog, confirmChange,
  priorities, tasks as statuses, levels, dictionary, today, daysAfter, daysBetween, fmtDateTime, notify, query, exportCsv
} from '../core.js';

const labels = ctx => dictionary(ctx,'task-status',statuses);
const priorityLabels = ctx => dictionary(ctx,'priority',priorities);
const manages = (ctx,item) => ctx.me.scope==='all' || ctx.user.memberId===item.managerId;
const editable = (ctx,t) => t.canEdit && ctx.can('task:edit');
const detail = id=>'task-detail/'+id;
const childName = task=>task.level==='task'?'子任务':'小任务';
const columnStatus={todo:'pending',progress:'in_progress',review:'submitted',done:'completed'};
const columnNames={todo:'待处理',progress:'进行中',review:'待审核',done:'已完成'};
const numberField = (key,label,value,attrs) => field(key,label,value,{type:'number',attrs:'min="0" '+attrs});
const comments={discussion:'讨论',question:'问题',solution:'解决方案',note:'备注'};

export const progress = item=>`<span class="item-progress"><progress value="${esc(item.progress)}" max="100"></progress>${esc(item.progress)}%</span>`;
const taskLink = t=>link(detail(t.id),t.title);
const indent = {task:'',subtask:'↳ ',minitask:'　↳ '};
const workTitle = t=>indent[t.level]+t.title;

// The API returns a flat list. Keep visible descendants when a filter hides the parent.
function hierarchy(rows) {
  const byParent=new Map();
  const ids=new Set(rows.map(t=>t.id));
  for(const t of rows) {
    const key=ids.has(t.parentId)?t.parentId:null;
    if(!byParent.has(key))byParent.set(key,[]);
    byParent.get(key).push(t);
  }
  const children=id=>(byParent.get(id)||[]).flatMap(t=>[t,...children(t.id)]);
  return children(null);
}

async function assignmentFields(ctx,project,t,parent) {
  const [members,all] = await Promise.all([
    ctx.api.get('/projects/'+project.id+'/members'),
    ctx.api.get('/tasks?projectId='+project.id)
  ]);
  const people=named(members.filter(m=>m.status==='active'));
  const dispatch=ctx.can('task:dispatch') && manages(ctx,project);
  const isMember=people.some(([id])=>id===ctx.user.memberId);
  const assignee=t.id?t.assigneeId:(isMember?ctx.user.memberId:'');
  const tasks=hierarchy(all);
  const parents=tasks.filter(x=>x.level!=='minitask').map(x=>[x.id,workTitle(x)]);
  const dependencies=tasks.filter(x=>x.id!==t.id).map(x=>[x.id,workTitle(x)]);
  const parentField=t.id||parent?'':select('parentId','上级任务',[['','无（一级任务）'],...parents]);
  const assignment=dispatch?select('assigneeId','负责人',[['','未分配'],...people],assignee):
    `<p class="subtle">负责人　${esc(t.id?t.assignee||'未分配':ctx.user.name)}</p>`;
  const blocked=!t.id&&!dispatch&&!isMember;
  return {
    html:grid(parentField,assignment)+
      (blocked?'<p class="error-box">请先联系项目负责人将你加入项目，再创建任务。</p>':'')+
      (dispatch?checks('participantIds','参与人',people,t.participantIds):'')+
      (dependencies.length?checks('dependencies','前置任务',dependencies,t.dependencies):''),
    blocked, dispatch
  };
}

async function editTask(ctx,projects,{t={},parent,projectId}={}) {
  if(!projects.length)return notify('请先创建或加入一个项目。');
  const fixed=t.projectId||parent?.projectId;
  const project=projects.find(x=>x.id===(fixed||projectId))||projects[0];
  let assignment=await assignmentFields(ctx,project,t,parent);
  const body=field('title','任务标题',t.title,{required:true,attrs:'maxlength="300"'})+
    (fixed?`<p class="subtle">所属项目　${esc(project.name)}${parent?'　/　'+esc(parent.title):''}</p>`:
      select('projectId','所属项目',named(projects),project.id,true))+
    grid(
      select('priority','优先级',priorityLabels(ctx),t.priority||'medium',true),
      select('status','任务状态',labels(ctx),t.status||'pending',true),
      date('startDate','开始日期',t.startDate),date('endDate','结束日期',t.endDate),
      date('due','到期日',t.due),
      numberField('progress','进度（%）',t.progress??0,'max="100" step="1"'),
      numberField('estimatedHours','预估工时（小时）',t.estimatedHours,'max="100000" step="any"'),
      numberField('storyPoints','故事点',t.storyPoints,'max="999999.99" step="0.01"')
    )+`<div class="assignment-fields">${assignment.html}</div>`+
    field('tag','标签',t.tag,{attrs:'maxlength="100"'})+
    field('description','任务描述',t.description,{type:'textarea',attrs:'maxlength="20000"'})+
    customForm(ctx,'task',t.customFields);

  const title=t.id?'编辑'+levels[t.level]:parent?'新建'+childName(parent):'新建任务';
  const form=dialog(ctx,title,body,async (v,form)=>{
    if(!assignment || assignment.blocked)throw Error('请先选择可分配的项目。');
    const fields=new FormData(form);
    const data={title:v.title,priority:v.priority,status:v.status,startDate:v.startDate,endDate:v.endDate,
      due:v.due,progress:Number(v.progress),storyPoints:Number(v.storyPoints),estimatedHours:Number(v.estimatedHours),
      tag:v.tag,description:v.description,dependencies:fields.getAll('dependencies'),customFields:customValues(ctx,'task',form)};
    if(assignment.dispatch) {
      data.assigneeId=v.assigneeId;
      data.participantIds=fields.getAll('participantIds');
    }
    if(t.id) await ctx.api.patch('/tasks/'+t.id,{...data,version:t.version});
    else await ctx.api.post('/tasks',{...data,projectId:fixed||v.projectId,parentId:parent?.id||v.parentId||null});
    return t.id?'任务已更新':'任务已创建';
  });
  if(!form)return;
  const {status,progress,projectId:selector}=form.elements;
  function updateProgress() {
    if(status.value==='completed') {
      progress.value=100;
      progress.readOnly=true;
    } else if(progress.readOnly) {
      progress.readOnly=false;
      progress.value=t.progress<100?t.progress:0;
    }
  }
  status.onchange=updateProgress;
  updateProgress();
  const save=form.querySelector('[type=submit]');
  save.disabled=assignment.blocked;
  if(!selector)return;
  let revision=0;
  selector.onchange=async()=>{
    const revisionAtStart=++revision;
    const fields=form.querySelector('.assignment-fields');
    save.disabled=true;
    assignment=null;
    fields.textContent='正在读取项目成员和任务…';
    try {
      const next=await assignmentFields(ctx,projects.find(x=>x.id===selector.value),t);
      if(ctx.signal.aborted || revision!==revisionAtStart)return;
      assignment=next;
      fields.innerHTML=assignment.html;
      save.disabled=assignment.blocked;
    } catch(e) {
      if(revision===revisionAtStart) fields.textContent=e.message+' 请重新选择项目。';
    }
  };
}

async function changeStatus(ctx,t,status) {
  if(!editable(ctx,t) || t.status===status)return;
  await ctx.api.put('/tasks/'+t.id+'/status',{status,version:t.version});
  return '任务已更新为'+(labels(ctx)[status]||statuses[status]);
}

export function registerTaskActions(ctx,rows,projects) {
  const find=id=>rows.find(t=>t.id===id);
  Object.assign(ctx.actions,{
    'new-task':id=>editTask(ctx,projects,{projectId:id||ctx.q.projectId}),
    'new-child':id=>editTask(ctx,projects,{parent:find(id)}),
    'edit-task':id=>editTask(ctx,projects,{t:find(id)}),
    'task-status':id=>{
      const t=find(id);
      return dialog(ctx,'更新任务状态',`<p>${esc(t.title)}</p>`+
        select('status','任务状态',labels(ctx),t.status,true),v=>changeStatus(ctx,t,v.status));
    },
    'archive-task':id=>{
      const t=find(id);
      return confirmChange(ctx,'归档任务',`确认归档「${t.title}」？已归档的任务不再出现在看板和排期中。`,async()=>{
        await ctx.api.post('/tasks/'+t.id+'/archive',{version:t.version});
        if(ctx.route==='task-detail')ctx.go('tasks?projectId='+t.projectId);
        return '任务已归档';
      });
    }
  });
}

function taskTools(ctx,t) {
  const canEdit=editable(ctx,t);
  return `<div class="row-actions">${canEdit?btn('task-status','改状态',t.id,'link')+btn('edit-task','编辑',t.id,'link'):''}${
    t.level!=='minitask'&&ctx.can('task:create')?btn('new-child','新建'+childName(t),t.id,'link'):''}</div>`;
}
export function taskTable(ctx,rows) {
  const statusLabels=labels(ctx),priority=priorityLabels(ctx);
  return table(['任务标题','负责人','级别','状态','优先级','进度','起止日期','操作'],hierarchy(rows).map(t=>[
    link(detail(t.id),workTitle(t)),esc(t.assignee||'未分配'),esc(levels[t.level]),
    state(t.status,statusLabels),state(t.priority,priority),progress(t),range(t),taskTools(ctx,t)
  ]),empty('暂无任务',ctx.can('task:create')?'点击「新建任务」开始分配工作。':''));
}

function editDates(ctx,row,isProject,shift=0) {
  const name=isProject?row.name:row.title;
  const move=value=>value && shift ? daysAfter(value,shift) : value;
  const body=`<p class="confirm-body">${esc(name)}</p>`+
    (shift?`<p class="subtle">原计划　${range(row)}，${shift>0?'推迟':'提前'} ${Math.abs(shift)} 天</p>`:'')+
    grid(date('startDate','开始日期',move(row.startDate)),date('endDate','结束日期',move(row.endDate)));
  return dialog(ctx,'调整排期',body,async v=>{
    await ctx.api.patch((isProject?'/projects/':'/tasks/')+row.id,{...v,version:row.version});
    return '排期已更新';
  },'确认改期');
}

export function gantt(ctx,items,isProject=false) {
  if(!items.length)return empty(isProject?'暂无项目':'暂无任务');
  const rows=isProject?items:hierarchy(items);
  const byId=new Map(rows.map(r=>[r.id,r]));
  const editableRow=r=>isProject?r.canManage:editable(ctx,r);
  const values=rows.flatMap(r=>[r.startDate,r.endDate]).filter(Boolean).sort();
  const from=values[0]||today();
  const until=values.at(-1)||today();
  const total=Math.max(7,daysBetween(from,until)+1);
  const offset=day=>daysBetween(from,day)/total*100;
  const now=offset(today());
  const year=from.slice(0,4)!==daysAfter(from,total-1).slice(0,4);
  const scale=Array.from({length:year?5:7},(_,i)=>{
    const day=daysAfter(from,Math.round((total-1)*i/(year?4:6)));
    return `<span>${esc(year?day:day.slice(5))}</span>`;
  });
  ctx.actions['edit-dates']=id=>editDates(ctx,byId.get(id),isProject);
  ctx.mount=()=>{
    for(const bar of ctx.root.querySelectorAll('.gantt-bar.movable')) {
      const row=byId.get(bar.dataset.id);
      bar.onpointerdown=e=>{
        if(e.button!==0 || !e.isPrimary)return;
        e.preventDefault();
        const scale=bar.parentElement.getBoundingClientRect().width/total;
        bar.setPointerCapture(e.pointerId);
        let shift=0;
        const clear=()=>{
          bar.style.transform='';
          bar.classList.remove('moving');
          bar.onpointerup=bar.onpointermove=bar.onpointercancel=null;
        };
        bar.classList.add('moving');
        bar.onpointermove=move=>{
          shift=Math.round((move.clientX-e.clientX)/scale);
          bar.style.transform='translateX('+(shift*scale)+'px)';
        };
        bar.onpointercancel=clear;
        bar.onpointerup=()=>{
          clear();
          if(!ctx.signal.aborted)editDates(ctx,row,isProject,shift);
        };
      };
    }
  };
  return `<div class="gantt-scroll"><div class="gantt timeline">
    <div class="gantt-row"><span>${isProject?'项目':'任务'}名称</span><span class="scale">${scale.join('')}</span><span>计划起止日期</span></div>
    ${rows.map(r=>{
      const start=r.startDate||r.endDate, end=r.endDate||r.startDate;
      const name=isProject?r.name:workTitle(r);
      const modifiable=editableRow(r);
      const bar=start?`<span class="gantt-bar${r.status==='completed'?' done':''}${modifiable?' movable':''}" data-id="${esc(r.id)}"
          title="${esc(name)} · ${range(r)} · ${esc(r.progress)}%" style="left:${offset(start)}%;width:${(daysBetween(start,end)+1)/total*100}%"><i style="width:${Number(r.progress)}%"></i></span>`:
        '<small class="subtle">尚未排期</small>';
      return `<div class="gantt-row">${link(isProject?'project-detail/'+r.id:detail(r.id),name)}
        <div class="gantt-track">${bar}${now>=0&&now<100?`<i class="now" style="left:${now}%" title="今天"></i>`:''}</div>
        <span class="timeline-dates">${range(r)}${modifiable?btn('edit-dates','改期',r.id,'link'):''}</span></div>`;
    }).join('')}</div></div><div class="timeline-key"><i></i>计划时段　<i></i>已完成进度　<span></span>今天${rows.some(editableRow)?'　·　拖动进度条或点击「改期」调整日期。':''}</div>`;
}

function board(ctx,items) {
  const status=labels(ctx), priority=priorityLabels(ctx);
  ctx.mount=()=>{
    let dragged;
    for(const card of ctx.root.querySelectorAll('.task-column .list-card[draggable="true"]')) {
      card.ondragstart=e=>{
        dragged=items.find(t=>t.id===card.dataset.id);
        e.dataTransfer.setData('text/plain',dragged.id);
        e.dataTransfer.effectAllowed='move';
        card.classList.add('dragging');
      };
      card.ondragend=()=>{
        dragged=null;
        card.classList.remove('dragging');
        ctx.root.querySelectorAll('.drop-target').forEach(el=>el.classList.remove('drop-target'));
      };
    }
    for(const column of ctx.root.querySelectorAll('.task-column')) {
      const target=column.dataset.column;
      const accepts=()=>dragged && dragged.column!==target && status[columnStatus[target]];
      column.ondragover=e=>{
        if(!accepts())return;
        e.preventDefault();
        e.dataTransfer.dropEffect='move';
        column.classList.add('drop-target');
      };
      column.ondragleave=e=>{
        if(!column.contains(e.relatedTarget))column.classList.remove('drop-target');
      };
      column.ondrop=async e=>{
        e.preventDefault();
        if(!accepts())return;
        const t=dragged;
        dragged=null;
        try {
          notify(await changeStatus(ctx,t,columnStatus[target]));
          await ctx.refresh();
        } catch(error) {
          if(!ctx.signal.aborted)notify(error.message);
        }
      };
    }
  };
  const columns=Object.entries(columnNames).map(([key,name])=>{
    const list=items.filter(t=>t.column===key);
    const cards=list.map(t=>{
      const deadline=t.due||t.endDate;
      const late=deadline && deadline<today() && t.status!=='completed';
      return `<article class="list-card task-card" data-id="${esc(t.id)}" draggable="${editable(ctx,t)}">
        <div class="list-card-top">${state(t.priority,priority)}<span class="subtle">${esc(levels[t.level])}</span></div>
        <a href="#/${detail(t.id)}" class="card-title" draggable="false">${esc(t.title)}</a>
        <div class="list-card-meta">${esc(t.projectName)}${t.tag?'　·　'+esc(t.tag):''}</div>
        <div class="task-owner"><span class="owner-name"><b aria-hidden="true">${esc(Array.from(t.assignee||"·")[0])}</b>${esc(t.assignee||'未分配')}</span>${state(t.status,status)}</div>
        <progress aria-label="任务进度" value="${esc(t.progress)}" max="100"></progress>
        <div class="task-owner subtle"><span class="${late?'overdue':''}">${deadline?(late?'已逾期 · ':'截止 ')+esc(deadline):'未设截止日期'}</span><span>${esc(t.progress)}%</span></div>
        ${taskTools(ctx,t)}
      </article>`;
    }).join('');
    return `<section class="task-column" data-column="${key}"><h3><span class="kanban-label">${esc(name)}</span>${badge(list.length)}</h3>${cards||empty('暂无任务')}</section>`;
  });
  return `<div class="task-board">${columns.join('')}</div>`;
}

export async function tasks(ctx) {
  if(!ctx.can('task:view')||!ctx.can('project:view'))return empty('没有查看项目任务的权限');
  const {scope,projectId,priority,status,q=''}=ctx.q;
  const view=['list','gantt'].includes(ctx.q.view)?ctx.q.view:'board';
  const params=query({scope:scope==='mine'?'mine':'all',projectId});
  const [projects,data]=await Promise.all([
    ctx.api.get('/projects'),ctx.api.get((view==='board'?'/tasks/board?':'/tasks?')+params)
  ]);
  if(!projects.length) {
    const canCreate=ctx.has('projects') && ctx.can('project:create');
    return head('任务看板')+empty('还没有可用项目',canCreate?'请先创建项目，再添加任务。':'请联系项目负责人将你加入项目。',canCreate?link('projects','去创建项目','button primary'):'');
  }
  const all=view==='board'?Object.values(data).flat():data;
  const matching=rows=>rows.filter(t=>(scope!=='watching'||t.watching)&&(!priority||t.priority===priority)&&(!status||t.status===status)&&
    [t.title,t.projectName,t.assignee,t.tag].some(v=>v?.toLowerCase().includes(q.trim().toLowerCase())));
  const items=matching(all);
  registerTaskActions(ctx,items,projects);
  const statusNames=labels(ctx),priorityNames=priorityLabels(ctx);
  ctx.actions['export-tasks']=async()=>{
    const me=await ctx.api.get('/me');
    if(!me.menus.includes('tasks')||!me.actions.includes('task:view')||!me.actions.includes('project:view')||me.user.id!==ctx.user.id) {
      await ctx.refresh();
      return;
    }
    const visible=matching(await ctx.api.get('/tasks?'+params));
    if(!visible.length)return notify('当前没有可导出的任务。');
    exportCsv('任务清单.csv',[
      {key:'projectName',label:'项目'},{label:'级别',get:t=>levels[t.level]},{key:'title',label:'标题'},
      {key:'assignee',label:'负责人'},{label:'状态',get:t=>statusNames[t.status]||statuses[t.status]},
      {label:'优先级',get:t=>priorityNames[t.priority]||priorities[t.priority]},
      {key:'startDate',label:'开始日期'},{key:'endDate',label:'结束日期'},{key:'due',label:'到期日'},
      {key:'progress',label:'进度（%）'},{key:'estimatedHours',label:'预估工时'},{key:'actualHours',label:'实际工时'}
    ],hierarchy(visible));
  };
  const title=head('任务看板',`共 ${items.length} 个任务，${items.filter(t=>t.status==='completed').length} 个已完成`+
    (view==='board'&&items.some(t=>editable(ctx,t))?'。拖动卡片可更新状态。':''),
    (items.length?btn('export-tasks','导出 CSV'):'')+
    (ctx.can('task:create')?btn('new-task','新建任务',projectId,'button primary'):''));
  const controls=tabs([[ctx.url({view:null}),'看板','board'],[ctx.url({view:'list'}),'任务清单','list'],[ctx.url({view:'gantt'}),'甘特图','gantt']],view)+
    filters(input(q,'标题、项目、标签或负责人')+
      filter('projectId','项目',[['','全部项目'],...named(projects)],projectId)+
      filter('scope','范围',{'':'全部任务',mine:'我负责或参与的',watching:'我关注的'},scope)+
      filter('status','状态',{'':'全部状态',...statusNames},status)+
      filter('priority','优先级',{'':'全部优先级',...priorityNames},priority),'tasks?view='+view);
  if(!items.length && (q||scope||priority||status||projectId))return title+controls+empty('当前筛选范围暂无任务','请调整筛选条件，或在当前项目中新建任务。');
  const content=view==='board'?board(ctx,items):view==='gantt'?panel('任务甘特图',gantt(ctx,items)):panel('任务清单',taskTable(ctx,items));
  return title+controls+content;
}


function discussions(ctx,t,members) {
  const path='/tasks/'+t.id+'/discussions';
  ctx.actions['new-discussion']=replyTo=>dialog(ctx,replyTo?'回复讨论':'发表讨论',
    select('category','分类',comments,'discussion')+
    field('content','讨论内容','',{type:'textarea',required:true,attrs:'maxlength="10000"'})+
    checks('mentions','@ 提醒成员',members.filter(m=>m.status==='active'&&m.id!==ctx.user.memberId&&t.mentionable.includes(m.id)).map(m=>[m.id,m.name])),
    async (v,form)=>{await ctx.api.post(path,{...v,replyTo:replyTo||null,mentions:new FormData(form).getAll('mentions')});return '讨论已发表';},'发表');
  const quote=c=>{
    if(!c.replyTo)return '';
    const parent=t.discussions.find(d=>d.id===c.replyTo);
    return `<blockquote>${parent?esc(parent.user+' · '+parent.content.slice(0,120)):'原讨论已删除'}</blockquote>`;
  };
  ctx.actions['remove-discussion']=id=>confirmChange(ctx,'删除讨论','确认删除这条讨论？',async()=>{
    await ctx.api.del(path+'/'+id); return '讨论已删除';
  });
  const moderator=ctx.can('task:delete')&&manages(ctx,t);
  const content=t.discussions.map(c=>`<article class="discussion">
    <header><strong>${esc(c.user)}</strong>${badge(Object.hasOwn(comments,c.category)?comments[c.category]:c.category)}
      <time class="subtle">${esc(fmtDateTime(c.time))}</time>${moderator||(ctx.can('task:edit')&&c.memberId===ctx.user.memberId)?btn('remove-discussion','删除',c.id,'link danger'):''}</header>
    ${quote(c)}<p class="detail-desc">${esc(c.content)}</p>
    <div class="row-actions">${esc(c.mentionNames.map(name=>'@'+name).join(' '))}${ctx.can('task:edit')?btn('new-discussion','回复',c.id,'link'):''}</div></article>`).join('');
  return panel('讨论 · '+t.discussions.length,content||empty('还没有讨论'),ctx.can('task:edit')?btn('new-discussion','发表讨论'):'');
}

function historyPanel(t) {
  const types={'task.file':'上传附件','task.create':'创建任务','task.update':'更新任务','task.status_changed':'变更状态',
    'task.comment':'发表讨论','task.comment.remove':'删除讨论'};
  const entries=t.events.map(event=>{
    const {status,previousStatus,progress,previousProgress}=event.detail;
    const updates=[];
    if(status&&previousStatus&&status!==previousStatus)updates.push(statuses[previousStatus]+' → '+statuses[status]);
    if(progress!==undefined&&previousProgress!==undefined&&progress!==previousProgress)updates.push(previousProgress+'% → '+progress+'%');
    return [esc(fmtDateTime(event.time)),esc(event.user),esc(types[event.action]||event.action),esc(updates.join('　·　')||'—')];
  });
  return panel('最近动态',table(['时间','操作人','操作','变更内容'],entries));
}

export async function taskDetail(ctx) {
  const {taskDevelopment}=await import('./development.js');
  if(!ctx.can('task:view')||!ctx.can('project:view'))return empty('没有查看任务的权限');
  if(!ctx.id)return empty('缺少任务编号','',link('tasks','返回任务看板'));
  const t=await ctx.api.get('/tasks/'+encodeURIComponent(ctx.id));
  const [siblings,members]=await Promise.all([
    ctx.api.get('/tasks?projectId='+t.projectId),ctx.api.get('/projects/'+t.projectId+'/members')
  ]);
  const byId=new Map(siblings.map(row=>[row.id,row]));
  const project={id:t.projectId,name:t.projectName,managerId:t.managerId};
  registerTaskActions(ctx,[t,...siblings],[project]);
  const status=labels(ctx),priority=priorityLabels(ctx);
  const canArchive=ctx.can('task:delete')&&(manages(ctx,t)||ctx.user.memberId===t.assigneeId);
  ctx.actions['watch-task']=async()=>{
    await ctx.api.put('/tasks/'+t.id+'/watch',{watching:!t.watching});
    await ctx.refresh();
  };
  ctx.actions['claim-task']=()=>confirmChange(ctx,'领取任务','将自己设为负责人并开始处理这项任务。',async()=>{
    await ctx.api.post('/tasks/'+t.id+'/claim',{version:t.version});
    return '已领取';
  });
  const claimable=!t.assigneeId&&t.status==='pending'&&ctx.can('task:edit')&&members.some(m=>m.id===ctx.user.memberId);
  const actionBar=(claimable?btn('claim-task','领取任务','','button primary'):'')+btn('watch-task',t.watching?'取消关注':'关注任务')+link('tasks?projectId='+t.projectId,'项目看板','button')+
    (canArchive?btn('archive-task','归档',t.id,'button danger'):'')+
    (editable(ctx,t)?btn('task-status','改状态',t.id)+btn('edit-task','编辑任务',t.id,'button primary'):'');
  const parent=t.parentId&&byId.get(t.parentId);
  const root=t.level==='minitask'&&byId.get(t.taskId);
  const hierarchyLinks=[ctx.has('projects')?link('project-detail/'+t.projectId,t.projectName):esc(t.projectName),
    ...(root?[taskLink(root)]:[]),...(parent?[taskLink(parent)]:[])];
  const participants=t.participantIds.map(id=>members.find(m=>m.memberId===id)?.name||'已移除成员');
  const title=head(t.title,levels[t.level]+'　·　'+(status[t.status]||statuses[t.status])+'　·　'+t.progress+'%',actionBar);
  const fields=kv([
    ['负责人',t.assignee||'未分配'],['参与人',participants.join('、')||'—'],['优先级',priority[t.priority]||priorities[t.priority]],
    ['开始日期',t.startDate],['结束日期',t.endDate],['到期日',t.due],['标签',t.tag||'—'],['故事点',t.storyPoints],
    ['预估工时',Number(t.estimatedHours.toFixed(2))+' 小时'],['实际工时',Number(t.actualHours.toFixed(2))+' 小时'],
    ...customRows(ctx,'task',t.customFields)
  ]);
  const predecessors=t.dependencies.map(id=>byId.get(id)).filter(Boolean);
  const successors=siblings.filter(row=>row.dependencies.includes(t.id));
  const relations=[['前置任务',predecessors],['后续任务',successors]].map(([label,list])=>
    `<div class="row-actions"><span>${label}</span>${list.map(row=>taskLink(row)+state(row.status,status)).join('')||'—'}</div>`).join('');
  const intro=panel('任务信息',`<div class="task-path">${hierarchyLinks.join('　/　')}</div>${fields}
    <div class="task-links">${relations}</div><div class="detail-desc padded">${esc(t.description||'暂无任务描述')}</div>`,progress(t));
  const children=t.subTaskItems.flatMap(row=>[row,...row.miniTasks]);
  const nested=t.level==='minitask'?'':panel(childName(t)+' · '+t.subTaskItems.length,
    children.length?taskTable(ctx,children):empty('暂无'+childName(t)),
    ctx.can('task:create')?btn('new-child','新建'+childName(t),t.id):'');
  ctx.actions['task-upload']=()=>dialog(ctx,'上传任务附件',
    field('file','选择文件（最大 20 MB）','',{type:'file',required:true})+customForm(ctx,'document',{}),
    async (_,form)=>{
      const data=new FormData(form);
      data.set('visibility','project');
      data.set('projectId',t.projectId);
      data.set('taskId',t.id);
      data.set('category','任务附件');
      data.set('customFields',JSON.stringify(customValues(ctx,'document',form)));
      await ctx.api.upload('/documents',data);
      return '附件已上传';
    },'上传');
  ctx.actions['task-download']=id=>ctx.api.download('/documents/'+id+'/download',t.attachments.find(d=>d.id===id).filename);
  const files=ctx.can('document:view')?panel('附件 · '+t.attachments.length,
    t.attachments.length?'<div class="padded row-actions">'+t.attachments.map(d=>btn('task-download',d.filename,d.id,'link')).join('')+'</div>':empty('暂无附件'),
    ctx.can('task:edit')&&ctx.can('document:upload')?btn('task-upload','上传附件'):''):'';
  const records=await ctx.api.get('/tasks/'+t.id+'/development');
  return title+intro+nested+files+discussions(ctx,t,members)+taskDevelopment(ctx,records)+historyPanel(t);
}
