import {esc,link,notify} from './core.js';

function overlay(ctx,name,label,html){
  const box=document.createElement('dialog');
  box.className=name;
  box.setAttribute('aria-label',label);
  box.innerHTML=html;
  document.body.append(box);
  const close=()=>box.close();
  box.querySelector('.close').onclick=close;
  box.onclick=e=>{
    if(e.target.closest('a'))close();
    if(e.target!==box)return;
    const r=box.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)close();
  };
  ctx.signal.addEventListener('abort',close,{once:true});
  box.addEventListener('close',()=>{
    ctx.signal.removeEventListener('abort',close);
    box.remove();
  },{once:true});
  box.showModal();
  return box;
}

function drawer(ctx,id,load){
  const box=overlay(ctx,'task-drawer','任务详情',`
    <header class="overlay-head"><strong>任务详情</strong>${link('task-detail/'+id,'打开完整页面')}<button class="close" aria-label="关闭任务详情">×</button></header>
    <div class="drawer-body">正在加载…</div>`);
  const body=box.querySelector('.drawer-body');
  const origin=location.hash;
  let changed=false;
  const local={...ctx,id,root:body,actions:Object.create(null),refresh:async()=>{
    changed=true;
    await show();
  }};
  async function show(){
    if(!box.open)return;
    try{
      const html=await load(local);
      if(box.open)body.innerHTML=html;
    }catch(e){
      if(changed&&e.status===404){box.close();return;}
      body.textContent=e.message;
    }
  }
  body.onclick=async e=>{
    const button=e.target.closest('[data-action]');
    const fn=button&&local.actions[button.dataset.action];
    if(!fn||button.disabled)return;
    button.disabled=true;
    try{await fn(button.dataset.value,button);}
    catch(err){if(box.open)notify(err.message);}
    finally{button.disabled=false;}
  };
  box.addEventListener('close',async()=>{
    if(!changed||ctx.signal.aborted||origin!==location.hash)return;
    const position=window.scrollY;
    const left=ctx.root.querySelector('.task-board')?.scrollLeft;
    await ctx.refresh();
    if(location.hash!==origin)return;
    window.scrollTo(0,position);
    const board=document.querySelector('.task-board');
    if(board&&left!=null)board.scrollLeft=left;
  });
  show();
}

const targetMenus={'project-detail':'projects','task-detail':'tasks'};
const kinds={more:'搜索',project:'项目',task:'任务',affair:'事务',requirement:'需求',document:'文档',knowledge:'知识',announcement:'公告',tender:'标书',mindmap:'脑图'};
function palette(ctx){
  const box=overlay(ctx,'palette','快捷搜索',`
    <header class="overlay-head"><input autofocus type="search" maxlength="200" aria-label="快捷搜索" placeholder="搜索任务、项目、文档或菜单…">
      <button class="close" aria-label="关闭搜索">×</button></header>
    <div class="hits" aria-live="polite"></div><footer>↑ ↓ 选择　Enter 打开　Esc 关闭</footer>`);
  const field=box.querySelector('input'),hits=box.querySelector('.hits');
  const menus=Array.from(document.querySelectorAll('#navigation .nav-item'),a=>({route:a.hash,title:a.textContent.trim(),type:'menu'}));
  let timer,revision=0,active=0;
  const choose=n=>{
    const links=hits.querySelectorAll('a');
    if(!links.length)return;
    active=(n+links.length)%links.length;
    links.forEach((a,i)=>a.classList.toggle('selected',i===active));
    links[active].scrollIntoView({block:'nearest'});
  };
  function paint(items,message=''){
    hits.innerHTML=items.map(i=>`<a href="${esc(i.route)}"><small>${esc(kinds[i.type]||'菜单')}</small><span>${esc(i.title)}${i.summary?`<em>${esc(i.summary)}</em>`:''}</span></a>`).join('')+
      (message?`<p>${esc(message)}</p>`:'');
    choose(0);
  }
  field.oninput=()=>{
    const q=field.value.trim(),current=++revision;
    clearTimeout(timer);
    const filtered=menus.filter(m=>m.title.toLowerCase().includes(q.toLowerCase()));
    if(!q){paint(menus);return;}
    paint(filtered,'搜索中…');
    timer=setTimeout(async()=>{
      try{
        const data=await ctx.api.get('/search?limit=12&q='+encodeURIComponent(q));
        if(current!==revision||!box.open)return;
        const results=data.results.filter(item=>{
          const route=item.route.split(/[/?]/)[1];
          return ctx.has(targetMenus[route]||route);
        });
        const items=[...filtered,...results];
        if(data.total>12)items.push({route:'#/search?q='+encodeURIComponent(q),type:'more',title:'查看全部搜索结果'});
        paint(items,items.length?'':'没有匹配的内容');
      }catch(e){if(current===revision&&box.open)paint(filtered,e.message);}
    },180);
  };
  field.onkeydown=e=>{
    if(e.isComposing)return;
    if(e.key==='ArrowDown'||e.key==='ArrowUp'){e.preventDefault();choose(active+(e.key==='ArrowDown'?1:-1));}
    if(e.key==='Enter'){e.preventDefault();hits.querySelector('.selected')?.click();}
    if(e.key==='Escape'){e.preventDefault();box.close();}
  };
  box.addEventListener('close',()=>clearTimeout(timer));
  paint(menus);
}

export function installOverlays(ctx,load){
  if(ctx.has('search')){
    ctx.actions.palette=()=>palette(ctx);
    window.addEventListener('keydown',e=>{
      if(!(e.ctrlKey||e.metaKey)||e.altKey||e.key.toLowerCase()!=='k')return;
      e.preventDefault();
      if(!document.querySelector('dialog[open]'))palette(ctx);
    },{signal:ctx.signal});
  }
  const projectList=ctx.route==='project-detail'&&ctx.q.tab!=='gantt';
  if(!ctx.has('tasks')||!(ctx.route==='tasks'||projectList))return;
  ctx.root.addEventListener('click',e=>{
    const a=e.target.closest('a[href^="#/task-detail/"]');
    if(!a||e.button!==0||e.ctrlKey||e.metaKey||e.shiftKey||e.altKey)return;
    e.preventDefault();
    drawer(ctx,a.hash.split('/')[2],load);
  },{signal:ctx.signal});
}
