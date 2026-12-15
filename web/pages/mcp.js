import {esc,fmtDateTime,dialog,notify} from '../core.js';

const options=items=>items.map(([value,label])=>`<option value="${esc(value)}">${esc(label)}</option>`).join('');
const pretty=value=>esc(JSON.stringify(value,null,2));

function setup(root){
  root.innerHTML=`<h3>本机客户端接入</h3>
    <p>在项目目录安装组件并为当前账号签发本机令牌。不要在配置里填写密码。</p>
    <div class="mcp-grid">
      <label>客户端<select name="client"><option>Codex</option><option>Claude Desktop</option><option>Cursor</option></select></label>
      <label>连接模式<select name="mode"><option value="read">只读</option><option value="write">读写</option></select></label>
      <label>Node 可执行文件<input name="node" value="node"></label>
      <label>项目根目录<input name="folder" placeholder="/path/to/project-workspace"></label>
    </div>
    <pre data-install></pre>
    <p data-target></p><textarea rows="9" readonly aria-label="客户端配置"></textarea>
    <button class="button primary">复制配置</button>
    <p>把生成的条目合并到已有配置，重启客户端后检查工具列表。已有令牌时跳过签发步骤。</p>`;
  const output=root.querySelector('textarea');
  function update(){
    const value=name=>root.querySelector('[name='+name+']').value.trim();
    const client=value('client'),command=value('node')||'node',mode=value('mode');
    const folder=value('folder').replace(/[\\/]+$/,'')||'/path/to/project-workspace';
    const args=[folder+'/mcp/server.mjs'];
    if(mode==='write')args.push('--write');
    root.querySelector('[data-install]').textContent='npm run mcp:setup\nnode mcp/auth.mjs issue '+location.origin+' USERNAME '+mode+' 30';
    root.querySelector('[data-target]').textContent='将 USERNAME 换成登录名。配置文件为 '+({
      Codex:'.codex/config.toml',Cursor:'.cursor/mcp.json','Claude Desktop':'claude_desktop_config.json'
    })[client];
    output.value=client==='Codex'?`[mcp_servers.project_workspace]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\ndefault_tools_approval_mode = "writes"`:
      JSON.stringify({mcpServers:{project_workspace:{command,args}}},null,2);
  }
  root.querySelectorAll('input,select').forEach(el=>el.oninput=update);
  update();
  root.querySelector('button').onclick=async()=>{
    try{await navigator.clipboard.writeText(output.value);notify('配置已复制');}
    catch{output.select();notify('已选中配置，请手动复制');}
  };
}

const labels={
  claim_task:'领取任务',task_development:'开发记录',work_summary:'日报与周报素材',draft_weekly_report:'保存周报草稿',
  workspace_overview:'工作台',list_projects:'项目列表',project_members:'项目成员',project_activity:'项目动态',
  list_tasks:'任务列表',get_task:'任务详情',search_workspace:'全局搜索',list_notifications:'通知',
  search_knowledge:'文档搜索',read_document:'文档正文',create_task:'创建任务',update_task:'更新任务',
  comment_task:'任务讨论',create_affair:'创建事务',draft_hours:'工时草稿',preview_tasks:'批量预览',confirm_tasks:'批量提交'
};
const writes=new Set(['claim_task','draft_weekly_report','create_task','update_task','comment_task','create_affair','draft_hours','preview_tasks','confirm_tasks']);
const check=(name,id,text)=>`<label class="mcp-check"><input type="checkbox" name="${name}" value="${esc(id)}">${esc(text)}</label>`;

function issue(ctx,projects,settings){
  const form=dialog(ctx,'生成远程访问令牌',`<div class="mcp-panel">
    <div class="mcp-grid"><label>权限<select name="scope"><option value="read">只读</option><option value="write">读写</option></select></label>
      <label>有效天数<input type="number" required name="days" min="1" max="90" value="30"></label></div>
    <fieldset><legend>项目范围 · 未勾选时允许全部可见项目</legend>
      <div class="mcp-grid">${projects.map(p=>check('projects',p.id,p.name)).join('')}</div></fieldset>
    <fieldset><legend>工具范围 · 未勾选时允许全部可用工具</legend>
      <p>指定项目后将禁用跨项目工具。批量预览和提交需配对使用。</p>
      <div class="mcp-grid">${settings.tools.map(key=>check('tools',key,labels[key]||key)).join('')}</div></fieldset>
    <p>仅用于可信客户端。令牌只显示一次，请存入密钥管理器。</p></div>`,async({scope,days},el)=>{
      const data=new FormData(el),body={scope,days:Number(days)};
      for(const key of ['projects','tools'])if(data.has(key))body[key]=data.getAll(key);
      if(!body.tools&&el.dataset.cleared&&!confirm('没有勾选工具，将授予所选项目和权限范围内的全部可用工具，确认签发？'))throw Error('请勾选需要的工具');
      if(body.tools&&body.tools.includes('preview_tasks')!==body.tools.includes('confirm_tasks'))throw Error('请同时勾选批量预览和批量提交');
      const issued=await ctx.api.post('/mcp/tokens',body);
      if(!ctx.signal.aborted)window.prompt('复制并保存令牌。不要发到聊天中。',issued.token);
      return '令牌已签发';
    },'生成');
  form.onchange=()=>{
    const limited=!!form.querySelector('[name=projects]:checked');
    for(const box of form.querySelectorAll('[name=tools]')){
      box.disabled=(form.elements.scope.value==='read'&&writes.has(box.value))||(limited&&settings.restricted.includes(box.value));
      box.parentElement.hidden=box.disabled;
      if(box.disabled&&box.checked){box.checked=false;form.dataset.cleared='1';}
    }
  };
  form.onchange();
}

function history(ctx,root,projects,tokens){
  root.innerHTML=`<h3>我的 MCP 操作记录</h3><form class="mcp-grid">
    <label>令牌 ID<input name="tokenId" list="token-ids" placeholder="全部令牌"><datalist id="token-ids">${options(tokens.map(t=>[t.id,t.scope]))}</datalist></label>
    <label>项目<select name="projectId"><option value="">全部项目</option>${options(projects.map(p=>[p.id,p.name]))}</select></label>
    <label>操作<input name="action" placeholder="例如 task.create"></label>
    <button class="button primary">筛选记录</button></form><section></section>`;
  const form=root.querySelector('form'),list=root.querySelector('section');
  let query,seq=0;
  async function load(page){
    const current=++seq;
    list.textContent='正在查询…';
    try{
      const result=await ctx.api.get('/mcp/history?'+query+'&page='+page);
      if(seq!==current)return;
      list.innerHTML=result.items.map(row=>`<article>
        <strong>${esc(row.action)}</strong> · ${esc(fmtDateTime(row.at))}
        <p>${esc(projects.find(p=>p.id===row.projectId)?.name||row.projectId||'工作台')} · ${esc(row.target)}</p>
        <small>令牌 ${esc(row.tokenId||'—')}</small></article>`).join('')||'<p>没有符合条件的记录。</p>';
      list.insertAdjacentHTML('beforeend',`<div class="mcp-row"><button class="button" ${page===1?'disabled':''}>上一页</button>第 ${page} 页<button class="button" ${result.hasMore?'':'disabled'}>下一页</button></div>`);
      list.querySelectorAll('button').forEach((btn,i)=>btn.onclick=()=>load(page+(i?1:-1)));
    }catch(e){list.textContent=e.message;}
  }
  form.onsubmit=e=>{
    e.preventDefault();
    query=new URLSearchParams([...new FormData(form)].filter(([,value])=>value)).toString();
    load(1);
  };
  form.requestSubmit();
}

function batchView(batch){
  const multi=batch.operation==='batch';
  const title=multi?batch.summary.length+' 条任务':labels[batch.operation]||batch.operation;
  return `<details><summary>${esc(title)} · ${esc(fmtDateTime(batch.expiresAt))} 到期</summary>
    ${multi?batch.summary.map((item,i)=>`<article>
      <strong>${esc(item.title)}</strong><p>${esc(item.projectName)} · ${esc(item.assignee)}</p>
      <pre>${pretty(batch.payload[i])}</pre></article>`).join(''):`<pre>${pretty(batch.summary)}\n${pretty(batch.payload)}</pre>`}
    <div class="mcp-row">${multi?'<button class="button" data-edit>编辑任务</button>':''}
    <button class="button primary" data-approve="${esc(batch.id)}">授权 AI 提交${multi?'这批任务':'该操作'}</button></div></details>`;
}

async function editTasks(ctx,details,batch){
  const members=new Map();
  for(const item of batch.summary){
    if(!members.has(item.projectId))members.set(item.projectId,await ctx.api.get('/projects/'+item.projectId+'/members'));
  }
  details.querySelectorAll('article').forEach((article,i)=>{
    const item=batch.summary[i],task=batch.payload[i];
    const people=members.get(item.projectId).filter(m=>m.status==='active');
    const fields=[['title','任务标题','text'],['startDate','开始日期','date'],['endDate','结束日期','date'],['due','截止日期','date'],['estimatedHours','预计工时','number']];
    article.insertAdjacentHTML('beforeend',`<div class="mcp-grid">
      <label>负责人<select name="assigneeId">${options(people.map(m=>[m.id,m.name]))}</select></label>
      ${fields.map(([name,label,type])=>`<label>${label}<input type="${type}" name="${name}" value="${esc(task[name]??'')}" ${name==='title'?'required maxlength="300"':type==='number'?'min="0" step="any"':''}></label>`).join('')}
      </div>`);
    const owner=article.querySelector('select');
    owner.required=true;
    owner.value=task.assigneeId||item.assigneeId;
  });
  details.querySelector('[data-edit]').remove();
  details.querySelector('[data-approve]').textContent='保存修改并授权';
}

function editedTasks(details,batch){
  if(!details.querySelector('article input'))return;
  return [...details.querySelectorAll('article')].map((el,i)=>{
    const item={...batch.payload[i]};
    for(const input of el.querySelectorAll('input,select')){
      if(!input.reportValidity())throw Error('请检查任务字段');
      const value=input.value.trim();
      if(!value)delete item[input.name];
      else item[input.name]=input.type==='number'?Number(value):value;
    }
    return item;
  });
}

export async function manageMcp(ctx){
  const [pending,tokens,settings,projects]=await Promise.all(['/mcp/pending','/mcp/tokens','/mcp/settings','/projects'].map(path=>ctx.api.get(path).catch(e=>{
    if(path==='/projects'&&e.status===403)return [];
    throw e;
  })));
  if(ctx.signal.aborted)return;
  const modal=document.getElementById('editor');
  modal.innerHTML=`<header class="modal-head"><h2 id="editor-title">MCP 助手</h2><button class="close" aria-label="关闭">×</button></header>
    <div class="form mcp-panel">
      <nav>${['授权与令牌','操作记录','接入向导'].map(name=>`<button class="button">${name}</button>`).join('')}</nav>
      <p role="alert"></p>
      <section data-main>
        <div class="mcp-row"><strong>本账号审批策略</strong>
          <select aria-label="审批策略" name="approval"><option value="batch">仅批量任务需授权</option><option value="all">所有业务写入需授权</option></select>
          <button class="button" data-policy>保存策略</button><small>对本账号的所有 MCP 令牌生效。</small></div>
        <h3>待授权操作</h3>
        ${pending.map(batchView).join('')||'<p>暂无待授权操作。</p>'}
        <div class="mcp-row"><strong>我的访问令牌</strong><button class="button primary" id="issue-token">生成远程访问令牌</button></div>
        ${tokens.map(token=>`<p>${token.scope==='write'?'可写':'只读'} · ${esc(fmtDateTime(token.expiresAt))} 到期<br>
          <small>${esc(token.id)}</small> <button class="button" data-revoke="${esc(token.id)}">撤销</button><br>
          <small>${esc(token.projects?.map(id=>projects.find(p=>p.id===id)?.name||id).join('、')||'全部可见项目')} ·
          ${esc(token.tools?.map(key=>labels[key]||key).join('、')||'权限内全部工具')}</small></p>`).join('')||'<p>暂无有效令牌。</p>'}
      </section><section data-history hidden></section><section data-setup hidden></section></div>`;
  modal.querySelector('.close').onclick=()=>modal.close();
  const root=modal.querySelector('.mcp-panel'),tabs=root.querySelectorAll('nav button');
  tabs.forEach((btn,i)=>btn.onclick=()=>{
    tabs.forEach((tab,index)=>tab.classList.toggle('primary',i===index));
    root.querySelectorAll(':scope > section').forEach((section,index)=>section.hidden=i!==index);
    if(i===1)history(ctx,root.querySelector('[data-history]'),projects,tokens);
    if(i===2)setup(root.querySelector('[data-setup]'));
  });
  tabs[0].click();
  const policy=root.querySelector('[name=approval]');
  policy.value=settings.approval;
  root.querySelector('#issue-token').onclick=()=>{modal.close();issue(ctx,projects,settings);};
  for(const el of root.querySelectorAll('[data-approve],[data-revoke],[data-edit],[data-policy]')){
    el.onclick=async()=>{
      const error=root.querySelector('[role=alert]');
      error.textContent='';
      const {approve,revoke}=el.dataset;
      const details=el.closest('details');
      const batch=details&&pending.find(b=>b.id===details.querySelector('[data-approve]').dataset.approve);
      el.disabled=true;
      try{
        if(el.hasAttribute('data-policy')){
          if(policy.value==='batch'&&!confirm('切换后可写令牌可以直接执行单条业务写入，确认切换？'))return;
          await ctx.api.post('/mcp/settings',{approval:policy.value});
          notify('已更新审批策略');
          return;
        }
        if(el.hasAttribute('data-edit'))return await editTasks(ctx,details,batch);
        const tasks=approve?editedTasks(details,batch):undefined;
        if(!confirm(approve?'确认已核对全部内容并允许 AI 提交？':'确认撤销此令牌？连接将失效。'))return;
        await ctx.api.post(approve?'/mcp/approve':'/mcp/revoke',{id:approve||revoke,tasks});
        el.closest(approve?'details':'p').textContent=approve?'已授权。请让 AI 在到期前确认提交。':'已撤销';
      }catch(e){error.textContent=e.message;error.scrollIntoView({block:'nearest'});}
      finally{el.disabled=false;}
    };
  }
  modal.showModal();
}
