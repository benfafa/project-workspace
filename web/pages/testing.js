import {esc,head,btn,empty,panel,metrics,link,tabs,table,field,select,named,date,dialog,badge,fmtDateTime,filters,filter,confirmChange} from '../core.js';

const required={required:true}, area={...required,type:'textarea',attrs:'maxlength="5000"'};
const severities={high:'严重',medium:'一般',low:'轻微'};
const stages={open:'待修复',fixed:'待复测',closed:'已关闭'};
const verdict=r=>r?badge(r.passed?'通过':'失败',r.passed?'success':'error'):badge('未执行');
export async function testing(ctx){
  const projects=await ctx.api.get('/projects');
  if(!projects.length)return head('测试管理')+empty('暂无可测试项目','请先创建项目或加入项目。');
  const project=projects.find(p=>p.id===ctx.q.projectId)||projects[0];
  const base='/testing/'+project.id;
  const {plans,cases,runs,changes,members,manage}=await ctx.api.get(base);
  const plan=plans.find(p=>p.id===ctx.q.planId)||plans[0];
  const active=plan && !plan.closed;
  const canRun=active && ctx.can('qa:run');
  const items=cases.filter(c=>c.planId===plan?.id);
  const byId=new Map(items.map(c=>[c.id,c]));
  const history=runs.filter(r=>byId.has(r.caseId));
  const defects=history.filter(r=>r.defectId);
  const unresolved=defects.filter(d=>d.status!=='closed');
  const last=id=>history.find(r=>r.caseId===id);
  const passed=items.filter(c=>last(c.id)?.passed).length;
  const go=(id,tab='cases')=>'testing?projectId='+project.id+'&planId='+id+'&tab='+tab;
  const act=(key,label,id)=>btn(key,label,id,'link');
  const post=(op,body)=>ctx.api.post(base+'/'+op,{...body,planId:plan?.id});
  const bug=id=>defects.find(d=>d.defectId===id);
  const assign=d=>select('assigneeId','缺陷负责人',named(members),d?.assigneeId||ctx.user.memberId,true);
  const saveBug=(op,d,data)=>post(op,{...data,caseId:d.caseId,defectId:d.defectId,version:d.version});
  function execute(c,d){
    const result=select('result','执行结果',{pass:'通过',fail:'失败'},'pass',true);
    const fields=d?'':'<div id="qa-issue" hidden>'+assign()+select('severity','严重程度',severities,'medium',true)+'</div>';
    dialog(ctx,(d?'复测 · ':'执行 · ')+c.title,
      '<div class="page-copy">步骤　'+esc(c.steps)+'<br>预期　'+esc(c.expected)+'</div>'+result+fields+
      field('note','实际结果','',{...area,attrs:'maxlength="4000"'}),async data=>{
        const payload={...data,passed:data.result==='pass'};
        if(d)await saveBug('retest',d,payload);
        else await post('run',{...payload,caseId:c.id,version:c.version});
        return payload.passed?'执行通过':d?'缺陷已重新打开':'已记录失败并创建缺陷';
      });
    if(!d){
      const form=document.querySelector('#page-form');
      form.elements.result.onchange=()=>form.querySelector('#qa-issue').hidden=form.elements.result.value!=='fail';
    }
  }
  Object.assign(ctx.actions,{
    'new-plan':()=>dialog(ctx,'新建测试计划',field('title','计划名称','',required)+date('due','截止日期'),async data=>{
      const p=await post('plans',data);
      ctx.go(go(p.id));
    }),
    'new-case':()=>dialog(ctx,'新增用例',field('title','用例名称','',required)+field('steps','操作步骤','',area)+field('expected','预期结果','',area),data=>post('cases',data)),
    'close-plan':()=>confirmChange(ctx,'结束测试计划','结束后将保留用例和执行记录，不能再执行测试。',()=>post('close',{})),
    'run-case':id=>execute(byId.get(id)),
    'assign-bug':id=>dialog(ctx,'改派缺陷',assign(bug(id)),data=>saveBug('assign',bug(id),{...data,note:''})),
    'fix-bug':id=>dialog(ctx,'提交修复',field('note','修复说明','',area),data=>saveBug('fix',bug(id),data)),
    'retest-bug':id=>execute(byId.get(bug(id).caseId),bug(id))
  });
  const header=head('测试管理','按项目维护测试计划、执行记录与缺陷。',manage?btn('new-plan','新建计划','','button primary'):'')+
    filters(filter('projectId','项目',named(projects),project.id),'testing');
  if(!plan)return header+empty('该项目还没有测试计划',manage?'新建计划后添加测试用例。':'请项目经理建立测试计划。');
  const tab=ctx.q.tab||'cases';
  const heading=header+'<nav class="tabs">'+plans.map(p=>link(go(p.id),p.title+(p.closed?' · 已结束':''),p.id===plan.id?'tab active':'tab')).join('')+'</nav>'+
    metrics([['用例数',items.length],['已通过',passed],['待处理缺陷',unresolved.length],['执行次数',history.length]])+
    panel(plan.title+' · '+(plan.closed?'已结束':'进行中'),'<p class="padded">负责人　'+esc(plan.owner)+'　 截止　'+esc(plan.due||'未设置')+'</p>',
      manage&&active?(items.length&&passed===items.length&&!unresolved.length?btn('close-plan','结束计划'):'')+btn('new-case','新增用例','','button primary'):'')+
    tabs([['cases','测试用例'],['defects','缺陷'],['history','执行记录']].map(([id,label])=>[go(plan.id,id),label,id]),tab);
  if(tab==='history')return heading+table(['用例','结果','实际结果','执行人','时间'],history.map(r=>[
    esc(byId.get(r.caseId).title),verdict(r),esc(r.actual),esc(r.tester),fmtDateTime(r.createdAt)]));
  if(tab==='defects')return heading+table(['缺陷来源','严重程度','负责人','状态','操作'],defects.map(d=>{
    const id=d.defectId;
    const trail=changes.filter(x=>x.defectId===id).map(x=>'<p>'+esc(x.actor)+' · '+esc(x.action)+' · '+fmtDateTime(x.createdAt)+'<br>'+esc(x.note)+'</p>').join('');
    return ['<details><summary>'+esc(byId.get(d.caseId).title)+' · '+esc(d.actual)+'</summary>'+trail+'</details>',
      esc(severities[d.severity]),esc(d.assignee),badge(stages[d.status],d.status==='closed'?'success':'warning'),
      '<div class="row-actions">'+(canRun&&manage&&d.status!=='closed'?act('assign-bug','改派',id):'')+
      (canRun&&d.status==='open'&&d.assigneeId===ctx.user.memberId?act('fix-bug','提交修复',id):'')+
      (canRun&&d.status==='fixed'?act('retest-bug','复测',id):'')+'</div>'];
  }),empty('暂无缺陷'));
  return heading+table(['用例','步骤','预期结果','最近执行','操作'],items.map(c=>[
    esc(c.title),esc(c.steps),esc(c.expected),verdict(last(c.id)),
    unresolved.some(d=>d.caseId===c.id)?link(go(plan.id,'defects'),'处理缺陷'):canRun?act('run-case','执行',c.id):'—'
  ]),empty('暂无用例',manage&&active?'添加用例并填写步骤与预期结果。':''));
}
