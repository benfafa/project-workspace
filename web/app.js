import {installOverlays} from './overlays.js';
import {esc,client,empty,link,dialog,field,notify,query,scopes} from './core.js';
const dashboard=ctx=>import('./pages/workspace.js').then(module=>module.dashboard(ctx));
const myWork=ctx=>import('./pages/workspace.js').then(module=>module.myWork(ctx));
const search=ctx=>import('./pages/workspace.js').then(module=>module.search(ctx));
const team=ctx=>import('./pages/organization.js').then(module=>module.team(ctx));
const admin=ctx=>import('./pages/organization.js').then(module=>module.admin(ctx));
const fields=ctx=>import('./pages/organization.js').then(module=>module.fields(ctx));
const projects=ctx=>import('./pages/projects.js').then(module=>module.projects(ctx));
const projectDetail=ctx=>import('./pages/projects.js').then(module=>module.projectDetail(ctx));
const tasks=ctx=>import('./pages/tasks.js').then(module=>module.tasks(ctx));
const taskDetail=ctx=>import('./pages/tasks.js').then(module=>module.taskDetail(ctx));
const schedule=ctx=>import('./pages/schedule.js').then(module=>module.schedule(ctx));
const myAffairs=ctx=>import('./pages/schedule.js').then(module=>module.myAffairs(ctx));
const requirements=ctx=>import('./pages/requirements.js').then(module=>module.requirements(ctx));
const timesheet=ctx=>import('./pages/worklogs.js').then(module=>module.timesheet(ctx));
const approvals=ctx=>import('./pages/worklogs.js').then(module=>module.approvals(ctx));
const notifications=ctx=>import('./pages/worklogs.js').then(module=>module.notifications(ctx));
const documents=ctx=>import('./pages/documents.js').then(module=>module.documents(ctx));
const prd=ctx=>import('./pages/documents.js').then(module=>module.prd(ctx));
const knowledge=ctx=>import('./pages/documents.js').then(module=>module.knowledge(ctx));
const announcements=ctx=>import('./pages/documents.js').then(module=>module.announcements(ctx));
const evaluations=ctx=>import('./pages/documents.js').then(module=>module.evaluations(ctx));

// Only pages with an independent service are available in this build.
const routes = new Map([
  ['dashboard', ['总览看板',dashboard,'工作台','M3 3h7v8H3z M14 3h7v5h-7z M3 15h7v6H3z M14 12h7v9h-7z']],
  ['projects', ['项目管理',projects,'工作台','M3 5h7l2 3h9v12H3z M3 11h18']],
  ['requirements', ['需求管理',requirements,'工作台','M4 4h16v16H4z M8 8h8 M8 12h8 M8 16h5']],
  ['mobile-work', ['我的工作',myWork,'工作台','M5 20a7 6 0 0 1 14 0 M12 4a4 4 0 1 1 0 8 4 4 0 1 1 0-8z']],
  ['notifications', ['消息通知',notifications,'工作台','M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9 M10.3 21a2 2 0 0 0 3.4 0']],
  ['tasks', ['任务看板',tasks,'任务与事务','M3 3h18v18H3z M8 7v6 M12 7v10 M16 7v3']],
  ['team-schedule', ['团队排期',schedule,'任务与事务','M3 5h18v16H3z M3 10h18 M8 3v4 M16 3v4 M7 14h3 M14 17h3']],
  ['my-affairs', ['我的事务',myAffairs,'任务与事务','M4 4h16v16H4z M8 12l3 3 5-6']],
  ['timesheet', ['工时与周报',timesheet,'任务与事务','M12 2a10 10 0 1 0 0 20 10 10 0 1 0 0-20z M12 6v6l4 2']],
  ['approvals', ['审批中心',approvals,'任务与事务','M9 11l3 3 8-8 M20 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11']],
  ['documents', ['文档中心',documents,'知识与文档','M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z M14 2v6h6']],
  ['prd', ['PRD 管理',prd,'知识与文档','M4 4h16v16H4z M8 9h8 M8 13h8 M8 17h4']],
  ['knowledge', ['知识库',knowledge,'知识与文档','M4 19.5A2.5 2.5 0 0 1 6.5 17H20 M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z']],
  ['announcements', ['公告栏',announcements,'知识与文档','M3 11v2a2 2 0 0 0 2 2h2l5 4V5L7 9H5a2 2 0 0 0-2 2z M16 9a4 4 0 0 1 0 6']],
  ['testing',['测试管理',ctx=>import('./pages/testing.js').then(m=>m.testing(ctx)),'专项管理','M5 3h14v18H5z M8 9l3 3 5-6 M8 16h8']],
  ['management',['经营管理',ctx=>import('./pages/management.js').then(m=>m.management(ctx)),'专项管理','M3 3v18h18 M7 16v-4 M12 16V6 M17 16V9']],
  ['tenders',['标书与脑图',ctx=>import('./pages/tenders.js').then(m=>m.tenders(ctx)),'专项管理','M3 4h7v5H3z M14 14h7v5h-7z M6 9v7h8']],
  ['connectors',['集成与自动化',ctx=>import('./pages/connectors.js').then(m=>m.connectors(ctx)),'组织管理','M8 2v6 M16 2v6 M5 8h14v3a7 7 0 0 1-14 0z M12 18v4']],
  ['evaluations', ['工作评价',evaluations,'组织管理','M12 2l3.1 6.3 6.9 1-5 4.9 1.2 6.8L12 17.8 5.8 21l1.2-6.8-5-4.9 6.9-1z']],
  ['team', ['团队管理',team,'组织管理','M2 20a6 6 0 0 1 12 0 M8 4a4 4 0 1 1 0 8 4 4 0 1 1 0-8z M16 5a4 4 0 0 1 0 7 M17 15q5 0 5 5']],
  ['admin-center', ['管理中心',admin,'组织管理','M3 6h6 M13 6h8 M3 17h10 M17 17h4 M9 4h4v4H9z M13 15h4v4h-4z']],
  ['work-item-config', ['工作项配置',fields,'组织管理','M3 3h18v18H3z M3 9h18 M10 9v12']],
  ['search', ['全局搜索',search]],
  ['project-detail', ['项目详情',projectDetail,null,null,'projects']],
  ['task-detail', ['任务详情',taskDetail,null,null,'tasks']]
]);
const app=document.querySelector('#app');
const editor=document.querySelector('#editor');
let active;
const logo=`<svg viewBox="0 0 80 80" width="36" height="36" aria-hidden="true"><rect width="80" height="80" rx="19" fill="#183263"/><path d="M18 21H62M18 40H40M18 59H30" stroke="#fff" stroke-width="8" stroke-linecap="round"/><path d="M43 54L50 61L66 41" fill="none" stroke="#54e4bd" stroke-width="8" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
let compact=false;

function login(message='') {
  active?.abort();
  editor.close();
  history.replaceState(null,'','#/login');
  document.title='登录 · 协作空间';
  app.innerHTML=`<main class="login-wrap">
    <aside class="login-aside"><div class="wordmark">${logo} 协作空间</div>
      <div class="login-art">
        <div class="kicker">PROJECT WORKSPACE</div>
        <h1>项目、任务与排期<br>一处协作。</h1>
        <svg class="timeline-art" viewBox="0 0 460 222" aria-hidden="true">
          <defs><pattern id="ruling" width="45" height="38" patternUnits="userSpaceOnUse"><path d="M0 0h45v38H0" stroke="#385574" stroke-width="1" fill="none"/></pattern></defs>
          <rect width="452" height="192" fill="url(#ruling)"/>
          <path stroke="#80adfa" d="M90 22h80v37h66v37h43v42h57v33" fill="none" stroke-width="2"/>
          <path d="M259 0v205" stroke="#81e0cf" stroke-dasharray="4 4"/>
          <g fill="#6f9efd"><rect x="20" y="12" width="120" height="16" rx="4"/><rect x="107" y="50" width="109" height="16" rx="4"/>
          <rect x="185" y="88" width="130" height="16" rx="4" fill="#63d5bf"/><rect x="245" y="126" width="69" height="16" rx="4"/><rect x="327" y="164" width="102" height="16" rx="4"/></g>
          <circle cx="259" cy="5" r="4" fill="#81e0cf"/>
        </svg>
      </div><div class="login-note">团队项目管理系统</div>
    </aside>
    <section class="login-main"><form id="login-form">
      <div class="wordmark small">${logo} 协作空间</div>
      <h2>登录工作台</h2><p>使用管理员为你开通的账号登录</p>
      <div class="field"><label for="login-username">账号</label><input id="login-username" name="username" placeholder="请输入登录账号" autocomplete="username" autofocus required></div>
      <div class="field"><label for="login-password">密码</label><div class="pwd"><input id="login-password" name="password" type="password" placeholder="请输入密码" autocomplete="current-password" required><button type="button" class="link" id="toggle">显示</button></div></div>
      <div id="login-message" role="alert" class="form-error">${esc(message)}</div>
      <button class="button primary" id="login-submit">登录</button>
    </form></section></main>`;
  const form=app.querySelector('form'), submit=form.querySelector('#login-submit');
  client().get('/auth/wecom/status').then(status=>{
    if(status.enabled && form.isConnected)form.insertAdjacentHTML('beforeend','<a class="button" href="/api/v1/auth/wecom/start">企业微信登录</a>');
  }).catch(()=>{});
  form.querySelector('#toggle').onclick=e=>{
    const password=form.elements.password;
    password.type=password.type==='password'?'text':'password';
    e.currentTarget.textContent=password.type==='password'?'显示':'隐藏';
  };
  form.onsubmit=async e=>{
    e.preventDefault();
    if(submit.disabled)return;
    submit.disabled=true;
    try {
      const me=await client().post('/auth/login',Object.fromEntries(new FormData(form)));
      location.hash='#/'+(me.menus?.includes('dashboard')?'dashboard':me.menus?.[0] || 'dashboard');
    } catch(error) { form.querySelector('[role=alert]').textContent=error.message; }
    finally {submit.disabled=false;}
  };
}
function shell(ctx,title,current) {
  let group='',nav='';
  const categories=[...new Set([...routes.values()].map(r=>r[2]).filter(Boolean))];
  for(const id of categories.flatMap(group=>ctx.me.menus.filter(key=>routes.get(key)?.[2]===group))){
    const [label,,category,icon]=routes.get(id);
    if(!category || !ctx.has(id))continue;
    if(group!==category){group=category;nav+=`<div class="nav-label">${category}</div>`;}
    nav+=`<a title="${esc(ctx.me.menuLabels?.[id]||label)}" class="nav-item${current===id?' active':''}" data-route="${id}" href="#/${id}" ${current===id?'aria-current="page"':''}>
       <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${icon}"/></svg><span>${esc(ctx.me.menuLabels?.[id]||label)}</span></a>`;
  }
  const {user,scope,settings}=ctx.me;
  return `<div class="app-shell ${compact?'compact':''}"><aside class="sidebar" id="navigation">
    <div class="brand">${logo}<div class="brand-copy"><div class="brand-title">${esc(settings?.workspaceName||'协作空间')}</div><span class="brand-sub">项目工作台</span></div></div>
    ${nav}<footer class="sidebar-foot"><div class="profile"><div class="avatar">${esc(user.name[0])}</div><div><div class="profile-name">${esc(user.name)}</div><div class="profile-role">${esc(user.roleName)} · ${esc(scopes[scope])}</div></div></div>
    <div class="foot-links"><button class="link" data-action="mcp">MCP</button><button class="link" data-action="password">修改密码</button><button id="logout" class="link" data-action="logout">退出登录</button></div></footer>
    </aside><button class="nav-shade" aria-label="收起菜单" data-action="navigation"></button>
    <section class="workspace"><header class="topbar"><div class="breadcrumbs">
      <button class="rail-toggle icon-button" data-action="rail" aria-label="切换侧栏" aria-controls="navigation" aria-expanded="${!compact}">☰</button>
      <button class="menu-toggle icon-button" aria-label="打开菜单" aria-controls="navigation" data-action="navigation">☰</button>
      <span class="crumb-home">${ctx.has('dashboard')?link('dashboard','工作台'):'工作台'}　/　</span>
      ${current!==ctx.route&&routes.has(current)?link(current,ctx.me.menuLabels?.[current]||routes.get(current)[0])+' / ':''}<strong>${esc(title)}</strong></div>
      <div class="top-actions">${ctx.has('search')?`<button class="button palette-open" data-action="palette" aria-label="快捷搜索" aria-keyshortcuts="Control+k Meta+k">⌘ / Ctrl K</button><form id="quick-search"><input type="search" placeholder="搜索项目、任务和事务" class="top-search" aria-label="全局搜索" name="q"><button class="button">搜索</button></form>`:''}
        <button class="icon-button" title="刷新" aria-label="刷新" data-action="refresh">↻</button></div></header>
      <main class="page"><div class="page-body" aria-busy="true"><div class="empty">正在加载…</div></div></main></section></div>`;
}
function password(ctx) {
  const opts={type:'password',required:true,attrs:'autocomplete="new-password" minlength="8" maxlength="128"'};
  dialog(ctx,'修改密码',field('oldPassword','当前密码','',{type:'password',required:true,attrs:'autocomplete="current-password"'})+
    field('newPassword','新密码（至少 8 个字符）','',opts)+field('confirmPassword','再次输入新密码','',opts),
    async ({oldPassword,newPassword,confirmPassword})=>{
      if(newPassword!==confirmPassword)throw Error('两次输入的新密码不一致。');
      await ctx.api.post('/me/change-password',{oldPassword,newPassword});
      login('密码已修改，请重新登录。');
    },'修改并重新登录');
}
function errorBox(e) {
  return empty(e.status===403?'当前账号无权访问':e.status===404?'未找到记录':'加载失败',e.message,`<button class="button" data-action="refresh">重试</button>`);
}
async function render() {
  active?.abort();
  const generation=active=new AbortController();
  const signal=generation.signal;
  editor.close();
  editor.replaceChildren();
  const [path,search='']=location.hash.replace(/^#\/?/,'').split('?');
  const [route='dashboard',id]=path?path.split('/'):['dashboard'];
  const q=Object.fromEntries(new URLSearchParams(search));
  if(route==='gantt'){location.replace('#/projects?view=gantt');return;}
  app.onclick=null; app.onsubmit=null;
  app.innerHTML='<div class="empty">正在打开工作台…</div>';
  let me;
  try { me=await client('',signal).get('/me'); }
  catch(e) {
    if(signal.aborted)return;
    if(e.status===401){login();return;}
    app.innerHTML=errorBox(e);
    app.querySelector('button').onclick=render;
    return;
  }
  if(signal.aborted)return;
  if(route==='login'){location.replace('#/dashboard');return;}
  const ctx={
    signal,route,id,q,me,user:me.user,api:client(me.csrfToken,signal),actions:Object.create(null),
    can:key=>me.actions.includes(key),has:key=>me.menus.includes(key),
    refresh:()=>!signal.aborted && render(),
    url:patch=>path+'?'+query({...q,...patch}),
    go:route=>{if(!signal.aborted)location.hash='#/'+route;}
  };
  const [defaultTitle,view,,,parent] = routes.get(route)||['未启用的页面'];
  const title=me.menuLabels?.[route]||defaultTitle;
  document.title=title+' · '+(me.settings?.workspaceName||'协作空间');
  const locked=me.user.mustChangePassword;
  app.innerHTML=locked?`<main class="page"><div class="page-body"></div></main>`:shell(ctx,title,parent||route);
  const root=app.querySelector('.page-body');
  ctx.root=root;
  Object.assign(ctx.actions,{
    refresh:render,password:()=>password(ctx),
    mcp:async()=>{if(!locked)await (await import('./pages/mcp.js')).manageMcp(ctx);} ,
    rail:()=>{
      compact=app.querySelector('.app-shell').classList.toggle('compact');
      app.querySelector('.rail-toggle').setAttribute('aria-expanded',String(!compact));
    },
    navigation:()=>app.classList.toggle('nav-open'),
    logout:async()=>{await ctx.api.post('/auth/logout'); login();}
  });
  app.classList.remove('nav-open');
  app.onclick=async e=>{
    const el=e.target.closest('[data-action]');
    if(!el || el.disabled || !ctx.actions[el.dataset.action])return;
    el.disabled=true;
    try {await ctx.actions[el.dataset.action](el.dataset.value,el);}
    catch(e){if(!signal.aborted)notify(e.message);}
    finally {el.disabled=false;}
  };
  app.onsubmit=e=>{
    const form=e.target;
    if(form.id!=='quick-search' && !form.hasAttribute('data-filters'))return;
    e.preventDefault();
    const values=Object.fromEntries(new FormData(form));
    ctx.go(form.id==='quick-search'?'search?'+query(values):ctx.url({...values,page:undefined}));
  };
  if(locked){
    root.innerHTML=empty('请先修改初始密码','修改后使用新密码登录。','<button class="button primary" data-action="password">修改密码</button><button class="button" data-action="logout">退出登录</button>');
    password(ctx);return;
  }
  installOverlays(ctx,taskDetail);
  try {
    if(!view)root.innerHTML=empty('此功能尚未启用','请从菜单选择已开放的功能。');
    else if(!ctx.has(parent||route))root.innerHTML=empty('当前账号无权访问此页面','请联系管理员核对权限。');
    else if(parent && !/^[a-f\d-]{36}$/i.test(id||''))root.innerHTML=empty('记录地址有误', '',link(parent,'返回列表'));
    else{
      const html=await view(ctx);
      if(signal.aborted)return;
      root.innerHTML=html;
      ctx.mount?.();
    }
  } catch(error){if(!signal.aborted)root.innerHTML=errorBox(error);}
  finally{root.setAttribute('aria-busy','false');}
}
window.addEventListener('hashchange',render);
window.addEventListener('session-expired',()=>login('登录已失效，请重新登录。'));
window.addEventListener('pageshow',e=>{if(e.persisted)render();});
render();
