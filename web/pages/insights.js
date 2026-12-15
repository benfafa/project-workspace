import {date,filter,filters,esc,link,panel,empty,fmtDateTime,tasks,dictionary,table} from '../core.js';

const names={
  'project.create':'创建项目','project.update':'更新项目','project.member.add':'添加成员','project.member.remove':'移除成员',
  'task.file':'上传附件','task.create':'创建任务','task.update':'更新任务','task.status_changed':'变更状态','task.comment':'发表讨论','task.comment.remove':'删除讨论'
};
for(const [key,name] of [['milestones','里程碑'],['versions','版本']]){
  for(const [op,title] of [['create','创建'],['update','更新'],['remove','删除']])names['project.'+key+'.'+op]=title+name;
}
export function timeline(ctx,{events,hasMore},members){
  const {kind,actor,from,to}=ctx.q,page=Number(ctx.q.page||1);
  const controls=filters(filter('kind','动态类型',{'':'全部动态',project:'项目',task:'任务',discussion:'讨论',member:'成员',file:'附件'},kind)+
    filter('actor','操作人',[['','所有成员'],...members.map(m=>[m.id,m.name])],actor)+date('from','开始日期',from)+date('to','结束日期',to),
    'project-detail/'+ctx.id+'?tab=activity');
  const labels=dictionary(ctx,'task-status',tasks);
  return controls+panel('项目动态 · 第 '+page+' 页',events.length?`<ol class="activity-log">${events.map(e=>{
    const changes=[];
    if(e.oldStatus&&e.status!==e.oldStatus)changes.push((labels[e.oldStatus]||e.oldStatus)+' → '+(labels[e.status]||e.status));
    if(e.before!=null&&e.after!=null&&e.before!==e.after)changes.push(e.before+'% → '+e.after+'%');
    return `<li><time>${esc(fmtDateTime(e.time))}</time><div><strong>${esc(e.actor)}</strong> ${esc(names[e.action]||'更新记录')}
      ${e.taskId?link('task-detail/'+e.taskId,e.title):esc(e.title)}
      ${changes.length?'<p>'+esc(changes.join(' · '))+'</p>':''}</div></li>`;
  }).join('')}</ol>`:empty('暂时没有可见动态'))+
    `<nav class="row-actions">${page>1?link(ctx.url({page:page-1}),'上一页'):''}${hasMore?link(ctx.url({page:page+1}),'下一页'):''}</nav>`;
}

export function trends(days){
  const hours=n=>Number((n/60).toFixed(2));
  const total=key=>days.reduce((sum,d)=>sum+d[key],0);
  const chart=(series,label)=>{
    const max=Math.max(1,...days.flatMap(d=>series.map(([key])=>d[key])));
    return `<div class="series-key">${series.map(([key,name])=>`<span class="${key}">${name} · ${key==='minutes'?hours(total(key))+' h':total(key)}</span>`).join('')}</div>
      <div class="trend-scroll"><svg viewBox="0 0 850 190" role="img" aria-label="${label}，每日数据见下表">
      ${[15,80,145].map(y=>`<path d="M0 ${y}H850" stroke="#e3ebf1"/>`).join('')}
      ${days.map((d,i)=>`<g transform="translate(${34+i*60},0)">
      ${series.map(([key,name],j)=>{
        const x=(j-(series.length-1)/2)*22,h=117*d[key]/max;
        return `<rect x="${x-9}" y="${145-h}" width="18" height="${h}" rx="3" class="${key}"><title>${d.day} ${name} ${key==='minutes'?hours(d[key]):d[key]}</title></rect>
        ${h?`<text x="${x}" y="${139-h}">${key==='minutes'?hours(d[key]):d[key]}</text>`:''}`;
      }).join('')}<text y="171">${d.day.slice(5)}</text></g>`).join('')}</svg></div>`;
  };
  return panel('近 14 天 · 任务变化',chart([['added','新增任务'],['finished','完成次数']],'任务变化'))+
    panel('近 14 天 · 填报工时',chart([['minutes','填报工时']],'填报工时'))+
    panel('每日明细',`<p class="padded subtle">按北京时间统计当前可见的未归档任务。重复完成分次计入，工时按工作日期汇总，含草稿，不含已驳回记录。</p>`+
      table(['日期','新增任务','完成次数','填报工时'],days.slice().reverse().map(d=>[esc(d.day),d.added,d.finished,hours(d.minutes)+' h'])));
}
