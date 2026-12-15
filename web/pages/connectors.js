import {
  badge,btn,check,confirmChange,dialog,empty,esc,field,fmtDateTime,grid,head,link,named,
  options,panel,select,table,tabs,tasks,affairs,requirementStatuses
} from '../core.js';

const root='/connectors';
const labels={pending:'等待执行',running:'执行中',succeeded:'已完成',failed:'失败',cancelled:'已取消'};
const tones={pending:'warning',running:'processing',succeeded:'success',failed:'error'};
const purpose={
  automation:'按提交成功的业务事件触发站内通知或外部投递。',
  ai:'发送你输入的文本及最近五轮对话，不会自动读取业务数据。',
  embedding:'将输入文本转换为向量，可在作业详情查看结果。',
  'wecom-login':'将企业成员标识绑定到已开通的本地账号。',
  wecom:'向服务端指定的企业微信群发送文字消息。',
  webhook:'向固定接收端发送使用 HMAC 签名的 JSON 消息。',
  feed:'读取固定的 JSON 信息源，按关键词筛选内容。'
};
const tab=(key,query='')=>'connectors?tab='+key+query;
const tip=t=>'<p class="connector-tip">'+esc(t)+'</p>';
const active=s=>s?.configured&&s.enabled;
const status=j=>badge(labels[j.status],tones[j.status]);
const retryable=j=>['cancelled','failed'].includes(j.status);
const attempt=(j)=>['running','pending'].includes(j.status);
const rowButtons=(...buttons)=>'<div class="row-actions">'+buttons.filter(Boolean).join('')+'</div>';
const action=(name,value,label)=>btn(name,label,value,'link');
const pageOffset=q=>Math.max(0,parseInt(q.offset,10)||0);
function pager(ctx,count){
  const offset=pageOffset(ctx.q);
  return rowButtons(offset&&link(ctx.url({offset:Math.max(offset-30,0)}),'上一页'),count>30&&link(ctx.url({offset:offset+30}),'下一页'));
}
function refreshWhenActive(ctx,items){
  if(!items.some(attempt))return;
  const timer=setTimeout(()=>{
    if(!ctx.signal.aborted&&!document.querySelector('#editor').open&&!document.hidden)ctx.refresh();
  },3000);
  ctx.signal.addEventListener('abort',()=>clearTimeout(timer),{once:true});
}
function key(){
  return Array.from(crypto.getRandomValues(new Uint8Array(16)),n=>n.toString(16).padStart(2,'0')).join('');
}
function run(ctx,s,conversationId){
  const idempotencyKey=key();
  const submit=async data=>{
    const row=await ctx.api.post(root+'/jobs',{...data,idempotencyKey,channel:s.channel,conversationId});
    ctx.go(s.channel==='ai'?tab('ai','&id='+row.conversationId):tab('history','&id='+row.id));
    return '已加入执行队列';
  };
  if(s.channel==='feed')return confirmChange(ctx,'读取信息源','向已配置的信息源请求最新内容，重复条目将更新。',()=>submit({}));
  dialog(ctx,s.label,tip(purpose[s.channel])+field('text',s.channel==='ai'?'问题':'文本','',{
    type:'textarea',required:true,attrs:'maxlength="'+(s.channel==='wecom'?600:8000)+'" autofocus'
  }),submit,'发送');
}

function settings(ctx,config,dict){
  ctx.actions['configure-connector']=k=>{
    const s=dict[k];
    const hints=s.configured?'停用后，等待中的作业将取消。已在执行的外部请求可能完成。':
      '服务端缺少或需校正 '+s.missing.join('、')+'。配置并重启服务后即可启用。';
    dialog(ctx,'配置 · '+s.label,field('label','显示名称',s.label,{required:true,attrs:'maxlength="60"'})+
      tip(purpose[k])+tip(hints)+check('enabled','启用此功能',s.enabled),async data=>{
      await ctx.api.put(root+'/settings/'+k,{version:s.version,label:data.label,enabled:!!data.enabled});
      return '集成设置已更新';
    });
  };
  const rows=config.settings.map(s=>{
    const k=s.channel;
    const canChange=k!=='wecom-login'||ctx.user.roleCode==='admin';
    const button=active(s)&&['ai','embedding','feed','wecom','webhook'].includes(k)?
      action('send-connector',k,({ai:'提问',embedding:'生成向量',feed:'立即读取'})[k]||'发送消息'):'';
    return [
      '<strong>'+esc(s.label)+'</strong>'+tip(purpose[k]),
      !s.configured?badge('待配置','warning'):s.enabled?badge('已启用','success'):badge('已关闭'),
      esc(s.model||k),
      rowButtons(canChange&&action('configure-connector',k,'配置'),button,
        k==='wecom-login'&&canChange&&link(tab('bindings'),'账号绑定'),
        k==='automation'&&link(tab('rules'),'管理规则'))
    ];
  });
  return panel('服务开关',table(['功能','当前状态','服务或模型','操作'],rows));
}

async function rules(ctx,config,dict){
  const [list,members]=await Promise.all([ctx.api.get(root+'/rules'),ctx.api.get('/team/members')]);
  const actions={automation:'站内通知',wecom:'企微群消息',webhook:'Webhook'};
  ctx.actions['new-rule']=()=>{
    const form=dialog(ctx,'新增自动化规则',
      field('name','规则名称','',{required:true,attrs:'maxlength="100"'})+
      grid(select('event','触发事件',config.events,'task.status_changed',true),select('statusFilter','变更后状态',[]))+
      grid(select('channel','执行动作',actions,'automation',true),
        select('recipientId','通知对象',[['','选择成员'],...named(members.filter(m=>m.status==='active'))]))+
      check('enabled','启用这条规则')+
      tip('规则只处理启用后产生的事件。外部消息包含事件标识、业务对象 ID 和状态。'),async data=>{
        await ctx.api.post(root+'/rules',{...data,enabled:!!data.enabled});
        return '规则已创建';
      });
    const el=form.elements;
    el.channel.onchange=()=>{
      const notice=el.channel.value==='automation';
      el.recipientId.closest('.field').hidden=!notice;
      el.recipientId.required=notice;
    };
    el.event.onchange=()=>{
      const event=el.event.value;
      const choices=event.startsWith('task.')?tasks:event==='affair.create'?affairs:event==='requirement.status'?requirementStatuses:null;
      el.statusFilter.innerHTML=options([['','任意状态'],...Object.entries(choices||{})]);
      el.statusFilter.closest('.field').hidden=!choices;
    };
    el.event.onchange();
  };
  ctx.actions['toggle-rule']=id=>{
    const r=list.find(item=>item.id===id);
    confirmChange(ctx,r.enabled?'停用规则':'启用规则',r.name,async()=>{
      await ctx.api.patch(root+'/rules/'+id,{enabled:!r.enabled});
      return '规则状态已更新';
    });
  };
  const rows=list.map(r=>[
    esc(r.name),esc(config.events[r.event]||r.event)+tip(tasks[r.statusFilter]||affairs[r.statusFilter]||requirementStatuses[r.statusFilter]||r.statusFilter),
    esc(r.recipient?actions[r.channel]+' · '+r.recipient:actions[r.channel]),
    !r.enabled?badge('已关闭'):active(dict.automation)&&active(dict[r.channel])?badge('已启用','success'):badge('等待启用服务','warning'),
    action('toggle-rule',r.id,r.enabled?'停用':'启用')
  ]);
  return panel('自动化规则',(!active(dict.automation)?tip('请在服务开关中启用事件自动化。外发消息还需开启对应服务。'):'')+
    table(['名称','事件与条件','动作','状态','操作'],rows,empty('暂无规则','新增规则后，业务变更将触发通知或投递。')),
    btn('new-rule','新增规则','','button primary'));
}

async function bindings(ctx,config,dict){
  const accounts=await ctx.api.get(root+'/bindings');
  ctx.actions['bind-wecom']=id=>{
    const row=accounts.find(item=>item.id===id);
    dialog(ctx,'企微账号绑定 · '+row.name,field('userId','企业微信成员 UserID',row.userId,{required:true,attrs:'maxlength="128"'})+
      tip('绑定后，该企业成员可登录此账号。更换绑定会注销该账号的所有当前会话。请先核对身份。'),
      async data=>{
        await ctx.api.put(root+'/bindings/'+id,data);
        return '账号已绑定';
      });
  };
  ctx.actions['unbind-wecom']=id=>confirmChange(ctx,'解除企微绑定','解除后该账号将退出所有会话，仍可通过密码登录。',async()=>{
    await ctx.api.put(root+'/bindings/'+id,{userId:null});
    return '绑定已解除';
  });
  return panel('企业微信与本地账号',(!active(dict['wecom-login'])?tip('企微登录未启用。完成服务端配置并启用后，登录页将显示企业微信入口。'):'')+
    table(['姓名','账号','企业成员 UserID','操作'],accounts.map(a=>[
      esc(a.name),esc(a.username),esc(a.userId||'未绑定'),rowButtons(dict['wecom-login'].configured&&action('bind-wecom',a.id,a.userId?'更换':'绑定'),
        a.userId&&action('unbind-wecom',a.id,'解绑'))
    ])));
}

async function history(ctx,config,dict){
  if(ctx.q.id){
    const item=await ctx.api.get(root+'/jobs/'+encodeURIComponent(ctx.q.id));
    refreshWhenActive(ctx,[item]);
    let answer=item.result?.answer||item.result?.message||'';
    if(item.result?.vector)answer=item.result.dimensions+' 维\n'+JSON.stringify(item.result.vector);
    if(item.channel==='feed'&&item.result)answer='读取 '+item.result.count+' 条内容';
    return panel(dict[item.channel]?.label||item.channel,
      '<div class="connector-content">'+status(item)+tip(item.lastError||'')+
      '<strong>作业内容</strong><pre>'+esc(item.payload.text||JSON.stringify(item.payload,null,2))+'</pre>'+
      (answer?'<strong>执行结果</strong><pre>'+esc(answer)+'</pre>':'')+'</div>'+
      table(['尝试','开始','结束','结果'],item.history.map(h=>[
        h.attempt,fmtDateTime(h.startedAt),fmtDateTime(h.finishedAt),esc(h.error||(h.finishedAt?'已完成':'执行中'))
      ]),empty('等待调度')),rowButtons(link(tab('history'),'返回执行记录'),retryable(item)&&action('retry-job',item.id,'重试')));
  }
  const rows=await ctx.api.get(root+'/jobs?offset='+pageOffset(ctx.q));
  return panel('执行记录',table(['创建时间','服务','状态','已尝试','最近错误','操作'],rows.slice(0,30).map(j=>[
    fmtDateTime(j.createdAt),esc(dict[j.channel]?.label||j.channel),status(j),j.attempts,esc(j.lastError||'—'),
    rowButtons(link(tab('history','&id='+j.id),'详情'),retryable(j)&&action('retry-job',j.id,'重试'))
  ]),empty('暂无执行记录')),pager(ctx,rows.length));
}

async function ai(ctx,config,dict){
  if(ctx.q.id){
    const chat=await ctx.api.get(root+'/conversations/'+encodeURIComponent(ctx.q.id));
    const pending=chat.turns.some(attempt);
    refreshWhenActive(ctx,chat.turns);
    return panel(chat.title,chat.turns.map(t=>
      '<article class="connector-content"><strong>我</strong><pre>'+esc(t.question)+'</pre>'+
      '<strong>助手</strong><pre>'+esc(t.answer||t.lastError||labels[t.status])+'</pre>'+
      link(tab('history','&id='+t.id),'执行详情')+'</article>').join(''),
      rowButtons(link(tab('ai'),'会话列表'),!pending&&active(dict.ai)&&btn('continue-chat','继续提问','','button primary')));
  }
  const rows=await ctx.api.get(root+'/conversations?offset='+pageOffset(ctx.q));
  return panel('我的 AI 会话',tip(active(dict.ai)?purpose.ai:'AI 对话未启用，已有会话仍可查看。')+
    table(['会话','最近提问'],rows.slice(0,30).map(c=>[link(tab('ai','&id='+c.id),c.title),fmtDateTime(c.updatedAt)]),
      empty('暂无会话')),rowButtons(pager(ctx,rows.length),active(dict.embedding)&&btn('send-connector','生成向量','embedding'),
      active(dict.ai)&&btn('send-connector','新建对话','ai','button primary')));
}

async function feed(ctx,config,dict){
  if(!active(dict.feed))return empty('信息源未启用','请联系管理员配置并开启信息源。');
  const {items,terms}=await ctx.api.get(root+'/articles');
  ctx.actions['edit-interests']=()=>dialog(ctx,'我的关注词',
    field('terms','关注词（每行一个，留空显示全部）',terms.join('\n'),{type:'textarea'}),async data=>{
      await ctx.api.put(root+'/interests',{terms:data.terms.split('\n').map(t=>t.trim()).filter(Boolean)});
      return '已更新关注词';
    });
  return panel('最新内容',tip(terms.length?'包含以下任一关键词的内容 · '+terms.join('、'):'展示最近读取的 100 条内容')+
    (items.map(item=>'<article class="connector-content"><strong>'+esc(item.title)+'</strong>'+
      tip(item.published||fmtDateTime(item.updatedAt))+'<pre>'+esc(item.summary)+'</pre></article>').join('')||empty('暂无匹配内容')),
    rowButtons(btn('edit-interests','设置关注词'),config.manage&&btn('send-connector','立即读取','feed','button primary')));
}

export async function connectors(ctx){
  const config=await ctx.api.get(root);
  const dict=Object.fromEntries(config.settings.map(s=>[s.channel,s]));
  const pages=[
    ...(config.manage?[['settings','服务开关',settings],['rules','自动化规则',rules]]:[]),
    ['ai','AI 会话',ai],['feed','信息源',feed],['history','执行记录',history],
    ...(ctx.user.roleCode==='admin'?[['bindings','企微绑定',bindings]]:[])
  ];
  const [chosen,,render]=pages.find(([k])=>k===ctx.q.tab)||pages[0];
  ctx.actions['send-connector']=k=>run(ctx,dict[k]);
  ctx.actions['continue-chat']=()=>run(ctx,dict.ai,ctx.q.id);
  ctx.actions['retry-job']=id=>confirmChange(ctx,'重试作业','将使用原作业标识重新执行，远端可能已收到之前的请求。',async()=>{
    await ctx.api.post(root+'/jobs/'+id+'/retry');
    return '已重新排队';
  });
  return head('集成与自动化',config.manage?'各项服务独立启用。地址和密钥由部署环境提供。':'',btn('refresh','刷新'))+
    tabs(pages.map(([k,label])=>[tab(k),label,k]),chosen)+await render(ctx,config,dict);
}
