import {
  badge,btn,checks,confirmChange,customForm,customValues,date,daysAfter,dialog,dictionary,empty,esc,exportCsv,
  field,filter,filters,grid,head,link,metrics,named,notify,panel,projects,query,select,state,table,tabs,today
} from '../core.js';

const root='/management';
const categories={travel:'差旅',purchase:'采购',external:'外包',other:'其他'};
const hours=minutes=>String(Math.round(minutes/60*100)/100);
const money=amount=>'¥ '+String(amount).replace(/\B(?=(\d{3})+\.)/g,',');
const percent=(n,total)=>total?Math.round(n*100/total)+'%':'—';
const count=(n,tone='error')=>n?badge(n,tone):'0';
const route=(tab,values={})=>'management?'+query({tab,...values});
const actions=items=>`<div class="row-actions">${items.join('')}</div>`;
const hint=copy=>`<p class="mg-note">${esc(copy)}</p>`;
const projectLink=(ctx,p)=>ctx.has('projects')?link('project-detail/'+p.id,p.name):esc(p.name);
const noProjects=ctx=>empty('暂无可见项目','创建或加入项目后，这里会显示实时统计。',ctx.has('projects')?link('projects','项目管理','button'):'');
const canChange=ctx=>ctx.can('management:edit');
const csvButton=ctx=>ctx.can('management:export')?btn('export-management','导出 CSV'):'';
const get=(ctx,path,params={})=>ctx.api.get(root+path+'?'+query(params));
function requestId(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  bytes[6]=bytes[6]&15|64;
  bytes[8]=bytes[8]&63|128;
  return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('').replace(/^(.{8})(.{4})(.{4})(.{4})/,'$1-$2-$3-$4-');
}
async function download(ctx,filename,headers,load){
  const me=await ctx.api.get('/me');
  if(me.user.id!==ctx.user.id||!me.menus.includes('management')||!me.actions.includes('management:export'))return notify('账号或权限已变化，请刷新页面');
  const rows=await load();
  if(ctx.signal.aborted)return;
  if(!rows.length)return notify('没有可导出的记录');
  exportCsv(filename+'-'+today()+'.csv',headers,rows);
}

function deliveryTable(ctx,rows){
  const labels=dictionary(ctx,'project-status',projects);
  return table(['项目','负责人','状态','进度','任务完成','逾期任务','按时交付','里程碑完成','逾期节点','预计 / 已批（小时）'],
    rows.map(r=>[projectLink(ctx,r),esc(r.manager),state(r.status,labels),
      `<span class="mg-progress"><progress value="${r.progress}" max="100"></progress>${r.progress}%</span>`,
      r.completed+' / '+r.tasks,count(r.overdue),percent(r.onTime,r.datedCompleted),r.achieved+' / '+r.milestones,
      count(r.overdueMilestones),hours(r.estimatedMinutes)+' / '+hours(r.approvedMinutes)]),noProjects(ctx));
}

async function reports(ctx){
  const {rows,summary:s}=await get(ctx,'/reports');
  ctx.actions['export-management']=()=>download(ctx,'项目交付',
    ['项目','负责人','进度','已完成','任务数','逾期任务','按时交付率','已完成里程碑','里程碑数','预计小时','已批小时'],
    async()=>(await get(ctx,'/reports',{export:1})).rows.map(r=>({
      项目:r.name,负责人:r.manager,进度:r.progress+'%',已完成:r.completed,任务数:r.tasks,逾期任务:r.overdue,按时交付率:percent(r.onTime,r.datedCompleted),
      已完成里程碑:r.achieved,里程碑数:r.milestones,预计小时:hours(r.estimatedMinutes),已批小时:hours(r.approvedMinutes)
    })));
  return metrics([['完成项目 / 全部',s.completedProjects+' / '+s.projects],['任务完成率',percent(s.completed,s.tasks)],
    ['逾期任务',s.overdue],['按时交付率',percent(s.onTime,s.datedCompleted)]])+
    panel('项目交付',deliveryTable(ctx,rows)+hint('进度取项目内各级任务的平均值。按时交付率统计已完成且有到期日和完成记录的任务，未设到期日时使用结束日期。工时仅统计当前可见任务。'),rows.length?csvButton(ctx):'');
}

function assignmentLink(ctx,item){
  const personal=item.kind==='affair';
  const path=personal?'my-affairs?scope=all&id='+item.id:'task-detail/'+item.id;
  return ctx.has(personal?'my-affairs':'tasks')?link(path,item.title):esc(item.title);
}
async function resources(ctx){
  const from=ctx.q.from||today();
  const params={from,to:ctx.q.to||daysAfter(from,6),projectId:ctx.q.projectId,capacity:ctx.q.capacity||8};
  const [report,choices]=await Promise.all([get(ctx,'/resources',params),ctx.api.get('/projects')]);
  const {cells,capacityMinutes,unassigned,unscheduled}=report;
  const status=i=>i.overloaded?'超负载':i.overlap?'排期重叠':'正常';
  const filterStatus=i=>!ctx.q.conflict||(ctx.q.conflict==='overloaded'?i.overloaded:i.overlap);
  const visible=cells.filter(filterStatus);
  const bar=filters(
    `<label class="filter-field"><span>从</span><input name="from" type="date" class="filter" required value="${esc(params.from)}"></label>
     <label class="filter-field"><span>至</span><input name="to" type="date" class="filter" required value="${esc(params.to)}"></label>
     <label class="filter-field"><span>日容量（小时）</span><input name="capacity" class="filter mg-capacity" type="number" min="0.1" max="24" step="0.1" required value="${esc(params.capacity)}"></label>`+
     filter('projectId','项目',[['','全部项目与事务'],...named(choices)],params.projectId)+
     filter('conflict','状态',{'':'全部',overloaded:'超负载',overlap:'排期重叠'},ctx.q.conflict),route('resources'));
  ctx.actions['export-management']=()=>download(ctx,'资源负载',['日期','成员','预计小时','容量小时','状态','工作项'],
    async()=>(await get(ctx,'/resources',{...params,export:1})).cells.filter(filterStatus).map(i=>({
      日期:i.day,成员:i.name,预计小时:hours(i.minutes),容量小时:hours(capacityMinutes),状态:status(i),工作项:i.items.map(x=>x.title).join('、')
    })));
  const issues=(title,items)=>items.length?panel(title+' · '+items.length,
    table(['工作项','项目','负责人','预计小时'],items.map(i=>[assignmentLink(ctx,i),esc(i.projectName),esc(i.name||'未分配'),hours(i.minutes)]))):'';
  return bar+metrics([['排期人数',new Set(cells.map(r=>r.memberId)).size],['预计投入（小时）',hours(cells.reduce((n,r)=>n+r.minutes,0))],
    ['重叠人次 / 日',cells.filter(r=>r.overlap).length],['超负载人次 / 日',cells.filter(r=>r.overloaded).length]])+
    panel('每日负载',table(['日期','成员','预计 / 容量（小时）','负载率','状态','工作项与当日预计工时'],
      visible.map(i=>[esc(i.day),esc(i.name),hours(i.minutes)+' / '+hours(capacityMinutes),
        percent(i.minutes,capacityMinutes),badge(status(i),i.overloaded?'error':i.overlap?'warning':'success'),
        i.items.map(item=>`<div>${assignmentLink(ctx,item)} · ${esc(item.projectName)} · ${hours(item.minutes)} 小时</div>`).join('')]),
      empty('所选期间没有匹配的排期'))+
      hint('按负责人把未完成任务和事务的预计工时均摊到排期内每个自然日。同一人同日有多项工作记为重叠，预计工时超过日容量记为超负载。未排期工作不计入日负载。'),
      (visible.length?csvButton(ctx):'')+(ctx.has('team-schedule')?link('team-schedule?'+query({date:from,projectId:params.projectId}),'调整排期','button'):''))
    +issues('已排期但未分配',unassigned)+issues('尚未排期',unscheduled);
}

function expenseEditor(ctx,path,item){
  const key=requestId();
  dialog(ctx,item?'编辑费用':'登记费用',
    grid(select('category','分类',categories,item?.category,true),date('spentOn','支出日期',item?.spentOn||today(),true),
      field('amount','金额（元）',item?.amount,{type:'number',required:true,attrs:'min="0.01" step="0.01"'}),
      field('voucher','凭证号',item?.voucher,{attrs:'maxlength="100"'}))+
    field('description','费用说明',item?.description,{required:true,attrs:'maxlength="500"'}),
    async values=>{
      if(item)await ctx.api.patch(path+'/expenses/'+item.id,{...values,version:item.version});
      else await ctx.api.post(path+'/expenses',{...values,requestId:key});
      return '费用已入账';
    });
}
async function rateEditor(ctx,path,projectId,rate){
  const key=requestId();
  const people=rate?[]:(await ctx.api.get('/projects/'+projectId+'/members')).filter(m=>m.status==='active');
  dialog(ctx,rate?'更正费率':'新增费率',
    (rate?hint((rate.name||'项目默认')+' · '+rate.effectiveOn+' 生效'):
      select('memberId','适用成员',[['','项目默认'],...named(people)],'')+date('effectiveOn','生效日期',today(),true))+
    field('hourlyRate','每小时成本（元）',rate?.hourlyRate,{type:'number',required:true,attrs:'min="0" step="0.01"'})+
    hint('按工作日期选择已生效的最新成员费率，其次使用项目默认费率。更正费率会重算该时段的历史成本。'),
    async values=>{
      if(rate)await ctx.api.patch(path+'/rates/'+rate.id,{...values,version:rate.version});
      else await ctx.api.post(path+'/rates',{...values,requestId:key});
      return '费率已更新';
    });
}

async function costs(ctx){
  if(!ctx.q.projectId){
    const rows=await get(ctx,'/costs');
    return panel('预算对账 · 元',table(['项目','预算','已核算人工','费用','合计','预算余额','待定价工时记录',''],
      rows.map(p=>[projectLink(ctx,p),money(p.budget),money(p.labor),money(p.expenses),money(p.total),
        p.balance.startsWith('-')?badge(money(p.balance),'error'):money(p.balance),count(p.unpriced,'warning'),
        link(route('costs',{projectId:p.id}),'查看明细 →')]),noProjects(ctx))+
      hint('1 万元 = 10,000 元。费用不含已作废记录。人工成本按已审批工时逐笔取整到分，缺少费率的记录暂不计入合计。'));
  }
  const projectId=ctx.q.projectId;
  const url='/costs/'+encodeURIComponent(projectId);
  const path=root+url;
  const {summary:s,expenses,labor,rates}=await get(ctx,url);
  const find=id=>expenses.find(e=>e.id===id);
  Object.assign(ctx.actions,{
    'new-expense':()=>expenseEditor(ctx,path),
    'edit-expense':id=>expenseEditor(ctx,path,find(id)),
    'void-expense':id=>dialog(ctx,'作废费用',hint(find(id).description+' · '+money(find(id).amount))+
      field('reason','作废原因','',{required:true,attrs:'maxlength="500"'}),
      async values=>{await ctx.api.post(path+'/expenses/'+id+'/void',{...values,version:find(id).version});return '已作废，记录保留';},'作废'),
    'new-rate':()=>rateEditor(ctx,path,projectId),
    'edit-rate':id=>rateEditor(ctx,path,projectId,rates.find(r=>r.id===id)),
    'cost-budget':()=>dialog(ctx,'调整项目预算',field('budget','项目预算（万元）',Number(s.budget)/10000,
      {type:'number',required:true,attrs:'min="0" step="0.000001"'})+hint('1 万元 = 10,000 元'),
      async values=>{await ctx.api.patch('/projects/'+projectId,{budget:Number(values.budget),version:s.version});return '预算已调整';}),
    'export-management':()=>download(ctx,'项目对账',['项目','类别','日期','说明','凭证','成员','分钟','费率','金额'],
      async()=>{
        const fresh=await get(ctx,url,{export:1});
        return [
          ...fresh.expenses.filter(e=>!e.voidedAt).map(e=>({项目:fresh.summary.name,类别:categories[e.category],日期:e.spentOn,说明:e.description,凭证:e.voucher,金额:e.amount})),
          ...fresh.labor.map(e=>({项目:fresh.summary.name,类别:'人工',日期:e.workDate,说明:e.title,成员:e.name,分钟:e.minutes,费率:e.hourlyRate,金额:e.amount??'待定价'}))
        ];
      })
  });
  return `<div class="mg-heading">${link(route('costs'),'← 全部项目')}<strong>${esc(s.name)}</strong>
      ${s.canEdit&&ctx.can('project:edit')?btn('cost-budget','调整预算'):''}${csvButton(ctx)}</div>`+
    metrics([['项目预算（元）',money(s.budget)],['已核算人工（元）',money(s.labor)],['费用（元）',money(s.expenses)],['预算余额（元）',money(s.balance)]])+
    panel('费用明细 · 合计支出 '+money(s.total),table(['日期','分类','凭证号','说明','金额（元）','状态','操作'],
      expenses.map(e=>[esc(e.spentOn),esc(categories[e.category]),esc(e.voucher||'—'),esc(e.description),money(e.amount),
        e.voidedAt?badge('已作废')+' '+esc(e.voidReason):badge('计入成本','success'),
        s.canEdit&&!e.voidedAt?actions([btn('edit-expense','编辑',e.id,'link'),btn('void-expense','作废',e.id,'link danger')]):'—']),
      empty('暂无费用记录')),s.canEdit?btn('new-expense','登记费用','','button primary'):'')+
    panel('已批工时 · '+hours(s.approvedMinutes)+' 小时',
      (s.unpriced?hint(s.unpriced+' 条工时缺少生效费率，暂未计入合计。请在下方设置费率。'):'')+
      table(['工作日期','成员','任务','工时（小时）','费率（元 / 小时）','人工成本（元）'],
        labor.map(e=>[esc(e.workDate),esc(e.name),esc(e.title),hours(e.minutes),e.hourlyRate??'—',e.amount??badge('待定价','warning')]),
        empty('暂无已审批工时'))+hint('仅核算已审批工时，归档任务已获批的工时仍然计入成本。'))+
    panel('人工费率',table(['适用成员','生效日期','元 / 小时','操作'],rates.map(r=>[esc(r.name||'项目默认'),esc(r.effectiveOn),
      r.hourlyRate,s.canEdit?btn('edit-rate','更正',r.id,'link'):'—']),empty('请先设置项目默认费率')),s.canEdit?btn('new-rate','新增费率'):'');
}

function saveLibrary(ctx,kind,item,key,body){
  const url=root+'/'+kind;
  return item?ctx.api.put(url+'/'+item.id,{...body,version:item.version}):ctx.api.post(url,{...body,requestId:key});
}
function archive(ctx,kind,item){
  confirmChange(ctx,'确认归档','将归档「'+item.name+'」，已有项目和任务会保留。',async()=>{
    await ctx.api.post(root+'/'+kind+'/'+item.id+'/archive',{version:item.version});
    return '已归档';
  });
}
async function editPortfolio(ctx,item){
  const options=await ctx.api.get('/projects');
  if(!options.length)return notify('请先创建或加入项目');
  const key=requestId();
  dialog(ctx,item?'编辑项目组合':'新建项目组合',
    field('name','组合名称',item?.name,{required:true,attrs:'maxlength="200"'})+
    field('objective','组合目标',item?.objective,{type:'textarea',attrs:'maxlength="2000"'})+
    date('targetDate','目标日期',item?.targetDate)+
    checks('projectId','选择项目',named(options),item?.projectIds)+hint('组合保存在本人账号下，汇总时只包含当前可见项目。'),
    async({name,objective,targetDate},form)=>{
      await saveLibrary(ctx,'portfolios',item,key,{name,objective,targetDate,projectIds:new FormData(form).getAll('projectId')});
      return '组合已保存';
    });
}
async function portfolios(ctx){
  const rows=await get(ctx,'/portfolios');
  const find=id=>rows.find(r=>r.id===id);
  Object.assign(ctx.actions,{
    'new-portfolio':()=>editPortfolio(ctx),
    'edit-portfolio':id=>editPortfolio(ctx,find(id)),
    'archive-portfolio':id=>archive(ctx,'portfolios',find(id))
  });
  return `<div class="mg-heading"><span>我的项目组合 · ${rows.length}</span>
    ${canChange(ctx)?btn('new-portfolio','新建组合','','button primary'):''}</div>`+
    (rows.length?rows.map(r=>{
      const s=r.summary;
      const costs=r.costs?`<span>预算 ${money(r.costs.budget)}</span><span>已支出 ${money(r.costs.total)}</span>
        <span>余额 ${money(r.costs.balance)}</span>${r.costs.unpriced?badge(r.costs.unpriced+' 笔工时待定价','warning'):''}`:'';
      return panel(r.name,`<div class="mg-overview"><p>${esc(r.objective||'暂未填写目标')}</p>
        <div class="mg-summary"><span>目标日 ${esc(r.targetDate||'—')}</span><span>${s.projects} 个项目</span>
        <span>平均进度 ${s.progress}%</span><span>完成任务 ${s.completed} / ${s.tasks}</span>${costs}</div></div>`+
        (s.projects?deliveryTable(ctx,r.projects):empty('组合内没有可见项目')),
        canChange(ctx)?btn('edit-portfolio','编辑',r.id,'link')+btn('archive-portfolio','归档',r.id,'link danger'):'');
    }).join(''):empty('还没有项目组合','选择多个项目，在同一个目标下查看进度与交付情况。'));
}

function taskLine(item={}){
  return `<div class="mg-template-item">
    <input aria-label="任务名称" name="title" value="${esc(item.title)}" required maxlength="300" placeholder="任务名称">
    <select name="depth" aria-label="任务层级">${['任务','子任务','小任务'].map((label,i)=>
      `<option value="${i+1}" ${item.depth===i+1?'selected':''}>${label}</option>`).join('')}</select>
    <input aria-label="第几天开始" name="startDay" value="${esc(item.startDay??1)}" type="number" required min="1" max="3650">
    <input aria-label="持续天数" name="duration" value="${esc(item.duration??1)}" type="number" required min="1" max="3650">
    <input aria-label="预计工时" name="estimatedHours" value="${esc(item.estimatedHours??0)}" type="number" step="any" min="0" max="100000" required>
    <button type="button" class="link danger" data-remove-line aria-label="删除此任务">删除</button></div>`;
}
function editTemplate(ctx,item){
  const key=requestId();
  const form=dialog(ctx,item?'编辑项目模板':'新建项目模板',
    field('name','模板名称',item?.name,{required:true,attrs:'maxlength="200"'})+
    field('description','说明',item?.description,{type:'textarea',attrs:'maxlength="2000"'})+
    hint('子任务归属前面最近的任务，小任务归属前面最近的子任务。第 1 天为项目开始日。')+
    `<div class="mg-lines"><div class="mg-template-item"><span>名称</span><span>层级</span><span>开始日</span><span>天数</span><span>小时</span></div>
     <div data-lines>${(item?.items||[{}]).map(taskLine).join('')}</div></div>
     <button type="button" class="link" data-add-line>＋ 添加任务</button>`,
    async({name,description},form)=>{
      const items=Array.from(form.querySelectorAll('[data-lines] .mg-template-item'),line=>{
        const value=key=>line.querySelector('[name='+key+']').value;
        return {title:value('title'),depth:Number(value('depth')),startDay:Number(value('startDay')),
          duration:Number(value('duration')),estimatedHours:Number(value('estimatedHours'))};
      });
      await saveLibrary(ctx,'templates',item,key,{name,description,items});
      return '项目模板已保存';
    });
  if(!form)return;
  const lines=form.querySelector('[data-lines]');
  form.querySelector('[data-add-line]').onclick=()=>{
    if(lines.children.length>=100)return notify('最多添加 100 个工作项');
    lines.insertAdjacentHTML('beforeend',taskLine());
    lines.lastElementChild.querySelector('input').focus();
  };
  lines.onclick=e=>{
    if(e.target.closest('[data-remove-line]')&&lines.children.length>1)e.target.closest('.mg-template-item').remove();
  };
}
async function instantiate(ctx,item){
  const key=requestId();
  const people=await ctx.api.get('/team/members');
  // The two object types can define identically named custom fields in the same form.
  const controls=(type,caption)=>{
    const html=customForm(ctx,type).replaceAll('customField.',type+'.customField.');
    return html?`<h3>${caption}</h3>${html}`:'';
  };
  const values=(form,type)=>customValues(ctx,type,{elements:{namedItem:key=>form.elements.namedItem(type+'.'+key)}});
  dialog(ctx,'从模板创建项目',
    hint(item.name+' · 将创建 '+item.items.length+' 个工作项，默认由你负责。')+
    field('name','新项目名称','',{required:true,attrs:'maxlength="200"'})+
    date('startDate','项目开始日',today(),true)+
    checks('memberId','额外项目成员',named(people.filter(m=>m.status==='active'&&m.id!==ctx.user.memberId)))+
    controls('project','项目字段')+controls('task','所有任务的默认字段'),
    async({name,startDate},form)=>{
      const result=await ctx.api.post(root+'/templates/'+item.id+'/instantiate',{
        name,startDate,version:item.version,requestId:key,memberIds:new FormData(form).getAll('memberId'),
        projectFields:values(form,'project'),taskFields:values(form,'task')
      });
      if(ctx.has('projects'))ctx.go('project-detail/'+result.projectId);
      return '项目及任务已创建';
    },'创建项目');
}
async function templates(ctx){
  const rows=await get(ctx,'/templates');
  const find=id=>rows.find(r=>r.id===id);
  Object.assign(ctx.actions,{
    'new-template':()=>editTemplate(ctx),
    'edit-template':id=>editTemplate(ctx,find(id)),
    'archive-template':id=>archive(ctx,'templates',find(id)),
    'apply-template':id=>instantiate(ctx,find(id))
  });
  return `<div class="mg-heading"><span>我的项目模板 · ${rows.length}</span>${canChange(ctx)?btn('new-template','新建模板','','button primary'):''}</div>`+
    (rows.length?rows.map(r=>panel(r.name,(r.description?hint(r.description):'')+
      table(['任务清单','层级','相对开始日','持续天数','预计小时'],r.items.map(i=>[
        esc('　'.repeat(i.depth-1)+i.title),['任务','子任务','小任务'][i.depth-1],'第 '+i.startDay+' 天',i.duration,Math.round(i.estimatedHours*100)/100])),
      canChange(ctx)?btn('edit-template','编辑',r.id,'link')+btn('archive-template','归档',r.id,'link danger')+
        (ctx.can('project:create')&&ctx.can('task:create')?btn('apply-template','创建项目',r.id,'button primary'):''):'')).join(''):
      empty('还没有项目模板','保存可复用的工作清单和时间安排，按项目开始日自动排期。'));
}

export async function management(ctx){
  if(!['management:view','project:view','task:view'].every(ctx.can))return empty('没有经营管理权限');
  const sections=[['reports','交付报表',reports],['resources','资源负载',resources],
    ...(ctx.can('cost:view')&&ctx.me.scope!=='self'?[['costs','成本对账',costs]]:[]),
    ['portfolios','项目组合',portfolios],['templates','项目模板',templates]];
  const [key,,render]=sections.find(([k])=>k===ctx.q.tab)||sections[0];
  return head('经营管理')+tabs(sections.map(([k,label])=>[route(k),label,k]),key)+
    `<div class="mg-page">${await render(ctx)}</div>`;
}
