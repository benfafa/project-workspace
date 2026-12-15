import {esc,btn,link,empty,table,panel,dialog,field,confirmChange,notify,fmtDateTime,today,daysAfter} from '../core.js';

function copy(value){
  if(!navigator.clipboard)return window.prompt('请复制以下内容',value);
  return navigator.clipboard.writeText(value).then(()=>notify('已复制')).catch(()=>window.prompt('请复制以下内容',value));
}
export async function development(ctx,p){
  const base='/projects/'+p.id;
  let html='';
  if(p.canManage){
    const path=base+'/github';
    const repos=await ctx.api.get(path);
    ctx.actions['bind-repo']=()=>dialog(ctx,'绑定 GitHub 仓库',
      field('repository','仓库名','',{required:true,attrs:'placeholder="owner/repository" maxlength="140"'})+
      '<p>保存后请复制一次性显示的密钥。前往 GitHub 仓库 Settings → Webhooks，填写接收地址和密钥，选择 application/json，订阅 Push、Pull requests、Pull request reviews 和 Issues。</p>',
      async values=>{
        const result=await ctx.api.post(path,values);
        window.prompt('请保存 Webhook Secret，关闭后无法再次查看。',result.secret);
        return '已创建绑定，请复制接收地址并完成 GitHub 配置';
      },'生成密钥');
    ctx.actions['hook-url']=id=>copy(location.origin+'/hooks/github/'+id);
    ctx.actions['unbind-repo']=id=>confirmChange(ctx,'解除仓库绑定','停止接收新事件，保留已关联的开发记录。',async()=>{
      await ctx.api.del(path+'/'+id);
      return '已解除绑定';
    });
    html+=panel('GitHub 仓库',repos.length?table(['仓库','最近接收','操作'],repos.map(r=>[
      esc(r.repository),r.lastReceived?esc(fmtDateTime(r.lastReceived)):'等待投递',
      btn('hook-url','复制接收地址',r.id,'link')+'　'+btn('unbind-repo','解绑',r.id,'link danger')
    ])):empty('还没有绑定仓库','绑定后使用任务详情里的关联标记连接提交、PR 和 Issue。'),btn('bind-repo','绑定仓库','','button primary'));
  }
  if(ctx.can('task:view')&&(ctx.can('timesheet:view')||ctx.can('timesheet:edit'))){
    const week=ctx.q.period==='week';
    const end=today(),start=week?daysAfter(end,-6):end;
    const report=await ctx.api.get(base+'/work-summary?from='+start+'&to='+end);
    ctx.actions['copy-report']=()=>copy([p.name+'　'+start+' 至 '+end,report.summary].join('\n'));
    const route='project-detail/'+p.id+'?tab=development&period=';
    const controls=link(route+'day','今天',week?'button':'button primary')+link(route+'week','近 7 天',week?'button primary':'button')+
      (report.items.length?btn('copy-report','复制摘要'):'');
    html+=panel('我的研发摘要',report.items.length?table(['任务','当前进度','本人操作','本人工时','关联开发事件'],report.items.map(t=>[
      link('task-detail/'+t.id,t.title),t.progress+'%',t.actions+' 次',t.minutes+' 分钟',t.linkedEvents+' 条'
    ]))+'<p class="padded subtle">包含草稿工时，不计已驳回记录。开发事件按接收时间统计，可能包含其他人的提交。</p>':
      empty('这段时间暂无记录','可查看近 7 天的任务操作、工时和关联开发事件。'),controls);
  }
  return html;
}

export function taskDevelopment(ctx,data){
  ctx.actions['copy-marker']=()=>copy(data.marker);
  const names={commit:'提交',pr:'PR',issue:'Issue'};
  const rows=data.events.map(e=>[
    esc(fmtDateTime(e.at)),esc(e.repository),
    `<a target="_blank" rel="noopener noreferrer" href="${esc(e.url)}">${names[e.kind]} ${esc(e.ref.slice(0,8))} · ${esc(e.title)}</a>`,
    esc(e.state),esc(e.author)
  ]);
  return panel('开发记录 · '+rows.length,
    '<p class="padded subtle">把 <code style="overflow-wrap:anywhere">'+esc(data.marker)+'</code> 写入提交信息、PR 或 Issue 的标题或正文。展示最近 100 条关联事件。</p>'+
    (rows.length?table(['接收时间','仓库','变更','状态','操作人'],rows):''),btn('copy-marker','复制关联标记'));
}
