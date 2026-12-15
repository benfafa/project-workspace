import {esc,fmtDateTime,dialog} from '../core.js';

export async function manageMcp(ctx){
  const [pending,tokens]=await Promise.all([ctx.api.get('/mcp/pending'),ctx.api.get('/mcp/tokens')]);
  if(ctx.signal.aborted)return;
  const modal=document.getElementById('editor');
  modal.innerHTML=`<header class="modal-head"><h2 id="editor-title">MCP 助手</h2><button class="close" aria-label="关闭">×</button></header>
    <div class="form"><h3>待授权任务</h3>
    ${pending.map(batch=>`<details><summary>${batch.summary.length} 条任务 · ${esc(fmtDateTime(batch.expiresAt))} 到期</summary>
      ${batch.summary.map((item,i)=>`<p><strong>${esc(item.title)}</strong><br>${esc(item.projectName)} · ${esc(item.assignee)}</p>
      <pre style="white-space:pre-wrap;overflow-wrap:anywhere">${esc(JSON.stringify(batch.payload[i],null,2))}</pre>`).join('')}
      <button class="button primary" data-approve="${esc(batch.id)}">授权 AI 提交这批任务</button></details>`).join('')||'<p>暂无待授权的批量录入。</p>'}
    <h3>我的访问令牌</h3>
    ${tokens.map(token=>`<p>${token.scope==='write'?'可写':'只读'} · ${esc(fmtDateTime(token.expiresAt))} 到期<br>
      <small>${esc(token.id)}</small> <button class="button" data-revoke="${esc(token.id)}">撤销</button></p>`).join('')||'<p>暂无有效令牌。</p>'}
    <button class="button" id="issue-token">生成远程访问令牌</button>
    <p role="alert"></p></div>`;
  modal.querySelector('.close').onclick=()=>modal.close();
  for(const el of modal.querySelectorAll('[data-approve],[data-revoke]')){
    el.onclick=async()=>{
      const {approve,revoke}=el.dataset;
      if(!confirm(approve?'确认已核对全部任务并允许 AI 提交？':'确认撤销此令牌？连接将失效。'))return;
      el.disabled=true;
      try{
        await ctx.api.post(approve?'/mcp/approve':'/mcp/revoke',{id:approve||revoke});
        el.closest(approve?'details':'p').textContent=approve?'已授权。请让 AI 在到期前确认提交。':'已撤销';
      }catch(e){el.disabled=false;modal.querySelector('[role=alert]').textContent=e.message;}
    };
  }
  modal.querySelector('#issue-token').onclick=()=>{
    modal.close();
    dialog(ctx,'生成远程访问令牌',`<label>权限 <select name="scope"><option value="read">只读</option><option value="write">读写（可直接创建和修改单条任务）</option></select></label>
      <label>有效天数 <input type="number" required name="days" min="1" max="90" value="30"></label>
      <p>仅用于可信客户端。令牌只显示一次，请存入密钥管理器。</p>`,async({scope,days})=>{
        const issued=await ctx.api.post('/mcp/tokens',{scope,days:Number(days)});
        if(!ctx.signal.aborted)window.prompt('复制并保存令牌。不要发到聊天中。',issued.token);
        return '令牌已签发';
      },'生成');
  };
  modal.showModal();
}
