import {
  esc,head,panel,empty,btn,link,table,tabs,kv,metrics,badge,state,range,query,notify,
  filter,input,filters,date,field,select,grid,checks,check,named,dialog,confirmChange,fmtDateTime
} from '../core.js';

const path={tenders:'/tenders',materials:'/tenders/materials',maps:'/tenders/maps',settings:'/tenders/settings'};
const title={tenders:'标书',materials:'素材',maps:'脑图'};
const auth={tenders:'tender:edit',materials:'material:edit',maps:'mindmap:edit'};
const names={tenders:'标书制作',materials:'素材库',maps:'项目脑图',settings:'解析与评分设置'};
const states={draft:'草稿',preparing:'编制中',submitted:'已递交',won:'已中标',lost:'未中标',void:'已作废'};
const workStates={todo:'待处理',progress:'进行中',done:'已完成'};
const resultTypes={extract:'正文解析',auto:'规则评分',manual:'人工评分'};
const route=(tab,id,extra={})=>'tenders?'+query({tab,id,...extra});
const action=(name,label,id='')=>btn(name,label,id,'button primary');
const plain=(v,alt='暂无正文')=>`<div class="padded detail-desc">${esc(v||alt)}</div>`;
const asDate=v=>String(v||'—');
const activeMembers=members=>named(members.filter(m=>m.status==='active'));
const money=n=>n==null?'—':n.toLocaleString('zh-CN',{minimumFractionDigits:2,maximumFractionDigits:2})+' 元';
const section=(tab,id,items,active)=>tabs(Object.entries(items).map(([key,label])=>[route(tab,id,{section:key}),label,key]),active);

function importText(form) {
  const file=form.querySelector('[data-import]');
  if(!file)return;
  file.onchange=async()=>{
    const chosen=file.files[0];
    if(!chosen)return;
    const error=form.querySelector('.form-error');
    error.textContent='';
    try {
      if(chosen.size>600000||!/\.(txt|md)$/i.test(chosen.name))throw Error('请选择不超过 600 KB 的 UTF-8 文本文件。');
      const decoded=new TextDecoder('utf-8',{fatal:true}).decode(await chosen.arrayBuffer());
      const area=form.elements.namedItem('content');
      const next=[area.value,decoded].filter(Boolean).join('\n');
      if(next.length>150000||next.includes('\0'))throw Error('正文最多 15 万字，请检查文件内容。');
      area.value=next;
    } catch(e) {
      error.textContent=e instanceof TypeError?'文件无法按 UTF-8 解码。':e.message;
      error.scrollIntoView({block:'nearest'});
    } finally {file.value='';}
  };
}

async function editor(ctx,tab,projects,row={}) {
  const tender=tab==='tenders',map=tab==='maps';
  const selected=projects.find(p=>p.id===(row.projectId||ctx.q.projectId))||projects[0];
  const canLink=!map&&ctx.can('document:view');
  const documents=canLink?await ctx.api.get('/documents'):[];
  const materials=tender?await ctx.api.get(path.materials):[];
  async function relations(projectId) {
    if(map)return '';
    let owner='';
    if(tender){
      const members=activeMembers(await ctx.api.get('/projects/'+projectId+'/members'));
      const choices=members.some(([id])=>id===ctx.user.memberId)?members:[['','选择负责人'],...members];
      owner=select('ownerId','标书负责人',choices,row.ownerId||ctx.user.memberId,true);
    }
    const docs=documents.filter(d=>d.projectId===projectId||d.visibility==='public');
    const sources=materials.filter(m=>m.projectId===projectId);
    return owner+(canLink?checks('documentIds','关联项目或公开文档',named(docs),(row.documents||[]).map(d=>d.id)):'')+
      (tender?checks('materialIds','引用项目素材',named(sources),(row.materials||[]).map(m=>m.id)):'');
  }
  const showQuote=tender&&ctx.can('cost:edit')&&row.status!=='submitted'&&(!row.id||row.quote!==undefined);
  const base=field('title',title[tab]+'名称',row.title,{required:true,attrs:'maxlength="300"'})+
    (row.id?'':select('projectId','所属项目',named(projects),selected.id,true));
  const extra=map?field('description','说明',row.description,{type:'textarea',attrs:'maxlength="2000"'}):
    tender?grid(field('code','标书编号',row.code,{required:!!row.id,placeholder:'留空自动生成',attrs:'maxlength="64"'}),
      field('customer','客户名称',row.customer),date('startDate','开始日期',row.startDate),date('endDate','投标截止日期',row.endDate,true))+
      (showQuote?field('quote','报价（元）',row.quote,{type:'number',attrs:'min="0" step="0.01"'}):''):
    field('category','素材分类',row.category,{required:true,attrs:'maxlength="80"'});
  const body=base+extra+(map?'':field('content',title[tab]+'正文',row.content,{type:'textarea',attrs:'maxlength="150000"'})+
    '<label class="tender-file">追加 UTF-8 文本（TXT 或 Markdown）<input type="file" data-import accept=".txt,.md"></label>')+
    `<div class="tender-relations">${await relations(selected.id)}</div>`;
  const form=dialog(ctx,(row.id?'编辑':'新建')+title[tab],body,async (v,form)=>{
    const values=new FormData(form);
    if(canLink)v.documentIds=values.getAll('documentIds');
    if(tender)v.materialIds=values.getAll('materialIds');
    if(showQuote){
      if(v.quote==='')delete v.quote;
      else v.quote=Number(v.quote);
    }
    if(row.id)await ctx.api.patch(path[tab]+'/'+row.id,{...v,version:row.version});
    else {
      const created=await ctx.api.post(path[tab],v);
      ctx.go(route(tab,created.id));
    }
    return title[tab]+'已保存';
  });
  if(!form||map)return;
  importText(form);
  const dropdown=form.elements.namedItem('projectId');
  if(!dropdown)return;
  let sequence=0;
  dropdown.onchange=async()=>{
    const rev=++sequence;
    const zone=form.querySelector('.tender-relations'),save=form.querySelector('[type=submit]');
    zone.textContent='正在切换项目…';
    save.disabled=true;
    try {
      const next=await relations(dropdown.value);
      if(sequence!==rev)return;
      zone.innerHTML=next;
      save.disabled=false;
    } catch(e) {if(sequence===rev)zone.textContent=e.message;}
  };
}

async function listing(ctx,tab,projects) {
  const rows=await ctx.api.get(path[tab]);
  const q=ctx.q;
  const tender=tab==='tenders',map=tab==='maps';
  const chosen=rows.filter(r=>(!q.projectId||r.projectId===q.projectId)&&
    (!q.status||r.status===q.status)&&(!q.owner||q.owner===r.ownerId)&&(!q.category||r.category===q.category)&&
    (!q.from||r.endDate>=q.from)&&(!q.to||r.endDate<=q.to)&&
    [r.title,r.projectName,r.author,r.code,r.customer,r.description].some(s=>s?.toLowerCase().includes((q.q||'').trim().toLowerCase())));
  const unique=(key,name)=>Object.fromEntries(rows.map(r=>[r[key],r[name]]));
  const filtering=input(q.q,'关键词')+filter('projectId','项目',[['','全部项目'],...named(projects)],q.projectId)+
    (tender?filter('status','投标状态',{'':'全部状态',...states},q.status)+
      filter('owner','负责人',{'':'全部负责人',...unique('ownerId','ownerName')},q.owner)+
      `<label class="filter-field"><span>截止日起</span><input type="date" class="filter" name="from" value="${esc(q.from)}"></label>
       <label class="filter-field"><span>截止日止</span><input type="date" class="filter" name="to" value="${esc(q.to)}"></label>`:
      !map?filter('category','分类',{'':'全部分类',...unique('category','category')},q.category):'');
  const summary=tender?metrics([['标书总数',chosen.length],['编制中',chosen.filter(r=>r.status==='preparing').length],
    ['已递交',chosen.filter(r=>r.status==='submitted').length],['已中标',chosen.filter(r=>r.status==='won').length]]):'';
  const extra=tender?['编号','客户','负责人','投标截止日期','状态']:map?['正文版本','创建人']:['分类','创建人'];
  const content=table([title[tab]+'名称','项目',...extra,'最近更新'],chosen.map(r=>[
    link(route(tab,r.id),r.title),esc(r.projectName),
    ...(tender?[esc(r.code),esc(r.customer||'—'),esc(r.ownerName),esc(r.endDate),state(r.status,states)]:
      [map?'V'+r.revision:esc(r.category),esc(r.author)]),esc(fmtDateTime(r.updatedAt))
  ]),empty(rows.length?'没有符合条件的记录':'暂无'+title[tab],ctx.can(auth[tab])?'可在当前页新建'+title[tab]+'。':'请联系项目负责人。'));
  const count=tab==='materials'?`${chosen.length} 份素材 · ${new Set(chosen.map(r=>r.category)).size} 个分类`:names[tab]+' · '+chosen.length;
  ctx.actions['new-'+tab]=()=>editor(ctx,tab,projects);
  return (rows.length?filters(filtering,route(tab)):'')+summary+
    panel(count,content,ctx.can(auth[tab])?action('new-'+tab,'新建'+title[tab]):'');
}

function linkedFiles(ctx,row) {
  ctx.actions['tender-download']=async id=>{
    const file=row.documents.find(d=>d.id===id);
    await ctx.api.download('/documents/'+id+'/download',file.filename);
  };
  if(!ctx.can('document:view'))return '';
  const docs=row.documents.map(d=>`<li>${btn('tender-download',d.title,d.id,'link')} <span class="subtle">${esc(d.filename)}</span></li>`).join('');
  return panel('关联文档 · '+row.documents.length,docs?`<ul class="tender-files">${docs}</ul>`:empty('尚未关联文档'),
    ctx.has('documents')?link('documents?projectId='+row.projectId,'文档中心'):'');
}

function workPanel(ctx,row,kind) {
  const label=kind==='task'?'标书任务':'检查项';
  const tasks=row.tasks.filter(w=>w.kind===kind);
  const url=path.tenders+'/'+row.id+'/tasks';
  ctx.actions['work-'+kind]=async id=>{
    const task=tasks.find(w=>w.id===id)||{};
    let fields='';
    if(row.canEdit){
      const members=activeMembers(await ctx.api.get('/projects/'+row.projectId+'/members'));
      fields=field('title',label+'名称',task.title,{required:true})+grid(
        select('assigneeId','执行人',members,task.assigneeId||row.ownerId,true),date('dueDate','计划完成日',task.dueDate));
    }
    fields+=select('status','进度',workStates,task.status||'todo')+field('note','处理说明',task.note,{type:'textarea',attrs:'maxlength="3000"'});
    return dialog(ctx,id?'更新'+label:'新建'+label,fields,async v=>{
      if(id)await ctx.api.patch(url+'/'+id,{...v,version:row.version});
      else await ctx.api.post(url,{...v,kind,version:row.version});
    });
  };
  ctx.actions['remove-'+kind]=id=>confirmChange(ctx,'删除'+label,'确认删除「'+tasks.find(w=>w.id===id).title+'」？',
    ()=>ctx.api.post(url+'/'+id+'/remove',{version:row.version}));
  const tableBody=table(['名称','执行人','计划完成日','状态','处理说明','操作'],tasks.map(w=>{
    const canUpdate=row.canEdit || (row.nextStatuses.length>0&&ctx.can('tender:task')&&w.assigneeId===ctx.user.memberId);
    return [esc(w.title),esc(w.assignee),esc(asDate(w.dueDate)),state(w.status,workStates),esc(w.note||'—'),
      `<div class="row-actions">${canUpdate?btn('work-'+kind,'更新',w.id,'link'):'—'}${row.canEdit?btn('remove-'+kind,'删除',w.id,'link danger'):''}</div>`];
  }),empty('暂无'+label));
  return panel(label+' · 已完成 '+tasks.filter(w=>w.status==='done').length+' / '+tasks.length,tableBody,row.canEdit?btn('work-'+kind,'新建'+label):'');
}

const ruleLine=(r={})=>`<fieldset class="criterion">
  ${grid(field('name','规则名称',r.name,{required:true}),field('points','满分',r.points,{type:'number',attrs:'min="1" max="100"',required:true}),
    field('keywords','关键词（逗号分隔）',r.keywords?.join('，'),{required:true}),
    select('mode','匹配条件',{any:'任意词命中',all:'所有词均命中'},r.mode))}
  <button class="link danger" type="button" data-remove>移除规则</button></fieldset>`;

function editRules(ctx,row) {
  const current=row.rules[0]?.rules||[{}];
  const body=`<div class="tender-criteria">${current.map(r=>ruleLine(r)).join('')}</div>
    <div class="row-actions"><button type="button" class="button" data-add>添加规则</button>
    <button type="button" class="button" data-preview>预览差异</button></div>
    <p class="detail-desc padded" role="status" data-diff></p>`;
  const endpoint=path.tenders+'/'+row.id+'/rules';
  function payload() {
    const rules=Array.from(form.querySelectorAll('.criterion'),el=>{
      const field=name=>el.querySelector('[name='+name+']').value;
      return {name:field('name'),mode:field('mode'),points:Number(field('points')),
        keywords:field('keywords').split(/[,，\n]/).map(s=>s.trim()).filter(Boolean)};
    });
    return {rules,version:row.version};
  }
  const form=dialog(ctx,'编辑评分规则',body,()=>ctx.api.post(endpoint,payload()),'保存新版本');
  if(!form)return;
  const diff=form.querySelector('[data-diff]');
  const list=form.querySelector('.tender-criteria');
  let lineId=0;
  const labelFields=line=>{
    const id=++lineId;
    for(const label of line.querySelectorAll('label[for]')){
      const control=label.nextElementSibling;
      label.htmlFor=control.id='criterion-'+id+'-'+control.name;
    }
  };
  for(const line of list.children)labelFields(line);
  form.oninput=()=>{diff.textContent='';};
  form.onclick=async e=>{
    if(e.target.hasAttribute('data-add')){
      if(list.children.length>=50){diff.textContent='最多设置 50 条规则。';return;}
      list.insertAdjacentHTML('beforeend',ruleLine());
      labelFields(list.lastElementChild);
      list.lastElementChild.querySelector('input').focus();
      diff.textContent='';
    } else if(e.target.hasAttribute('data-remove')){
      e.target.closest('.criterion').remove();
      diff.textContent='';
    } else if(e.target.hasAttribute('data-preview')&&form.reportValidity()){
      try {
        const response=await ctx.api.post(endpoint+'/preview',payload());
        diff.textContent=['满分 '+response.max,...[['新增','added'],['调整','changed'],['移除','removed']].map(
          ([title,key])=>title+'　'+(response[key].join('、')||'无'))].join('\n');
      } catch(err){diff.textContent=err.message;}
    }
  };
}

function resultsPanel(row) {
  const body=row.results.map(record=>{
    const r=record.result;
    const summary=record.kind==='extract'?r.lines+' 行 · '+r.characters+' 字':r.total+' / '+r.max+' 分';
    const content=record.kind==='extract'?
      r.sections.map(s=>`<div><strong>${esc(s.name)}</strong><p class="detail-desc">${esc(s.lines.join('\n')||'未匹配')}</p></div>`).join(''):
      table(['规则','得分','满分','匹配关键词'],r.details.map(d=>[esc(d.name),esc(d.points),esc(d.max),esc(d.matches.join('、')||'—')]))+
      plain(r.note);
    return `<details class="tender-record"><summary>${badge(resultTypes[record.kind],'processing')}　<strong>${esc(summary)}</strong>
      <span class="subtle">　${esc(record.author)}　${esc(fmtDateTime(record.createdAt))}</span></summary>
      <p class="subtle">标书 V${record.tenderVersion}　${record.ruleRevision?'规则 V'+record.ruleRevision:''}　正文 SHA-256　${esc(record.sourceHash)}</p>
      <div class="tender-result">${content}</div></details>`;
  }).join('');
  return panel('解析与评分历史 · '+row.results.length,body||empty('暂无历史记录'));
}

function scoring(ctx,row) {
  const endpoint=path.tenders+'/'+row.id;
  const rules=row.rules[0]?.rules||[];
  const {extraction,scoring}=row.settings;
  const canScore=row.canAnalyze&&!!rules.length;
  ctx.actions['edit-rules']=()=>editRules(ctx,row);
  ctx.actions['restore-rules']=revision=>confirmChange(ctx,'恢复评分规则','从 V'+revision+' 创建新规则版本，并保留既有评分记录。',()=>
    ctx.api.post(endpoint+'/rules',{version:row.version,restoreRevision:Number(revision)}));
  ctx.actions['tender-run']=async kind=>{
    const run=data=>ctx.api.post(endpoint+'/results',{version:row.version,kind,...data});
    if(kind==='manual'){
      const body=rules.map((r,i)=>field('score'+i,r.name+'（满分 '+r.points+'）',undefined,
        {type:'number',required:true,attrs:`min="0" max="${r.points}" step="1"`})).join('')+
        field('note','评分依据','',{type:'textarea',required:true,attrs:'maxlength="2000"'});
      return dialog(ctx,'人工评分',body,v=>run({scores:rules.map((_,i)=>Number(v['score'+i])),note:v.note}),'记录得分');
    }
    await run({});
    notify('结果已记录在本页历史中。');
    await ctx.refresh();
  };
  const actions=(row.canAnalyze&&extraction?btn('tender-run','解析正文','extract'):'')+
    (canScore&&scoring?btn('tender-run','自动评分','auto'):'')+(canScore?action('tender-run','人工评分','manual'):'');
  const intro=panel('本地处理',plain('正文解析'+(extraction?'已开启':'未开启')+'，自动评分'+(scoring?'已开启':'未开启')+
    '。仅处理已保存的标书正文。关键词命中计满分，结果需人工复核。'),actions);
  const renderRules=list=>table(['规则名称','匹配条件','关键词','满分'],list.map(r=>[
    esc(r.name),r.mode==='any'?'任意命中':'全部命中',esc(r.keywords.join('、')),esc(r.points)
  ]),empty('尚未配置评分规则','添加规则后即可记录人工评分。'));
  const history=row.rules.map((v,i)=>`<details class="tender-record">
    <summary>V${v.revision}　${esc(v.author)}　${esc(fmtDateTime(v.createdAt))}${!i?'　当前版本':''}</summary>
    ${renderRules(v.rules)}${row.canEdit&&i?btn('restore-rules','恢复此版本',v.revision):''}</details>`).join('');
  return intro+panel('当前评分规则'+(row.rules.length?' · V'+row.rules[0].revision:''),renderRules(rules),
    row.canEdit?btn('edit-rules','编辑评分规则'):'')+resultsPanel(row)+(history?panel('规则历史',history):'');
}

function tenderDetail(ctx,row) {
  ctx.actions['tender-status']=()=>dialog(ctx,'更新投标状态',
    `<p class="confirm-body">当前为${esc(states[row.status])}。递交后报价锁定，中标、未中标及作废后仅可查阅。</p>`+
    select('status','下一状态',[['','请选择'],...row.nextStatuses.map(key=>[key,states[key]])],'',true),
    v=>ctx.api.patch(path.tenders+'/'+row.id,{version:row.version,status:v.status}),'确认变更');
  const current=ctx.q.section==='score'?'score':'info';
  const nav=section('tenders',row.id,{info:'标书详情',score:'解析与评分'},current);
  if(current==='score')return nav+scoring(ctx,row);
  const summary=kv([['编号',row.code],['当前状态',states[row.status]],['客户',row.customer||'—'],
    ['负责人',row.ownerName],['开始日期',asDate(row.startDate)],['截止日期',row.endDate],
    ...(row.quote===undefined?[]:[['报价',money(row.quote)]])]);
  const sources=row.materials.map(m=>`<li>${link(route('materials',m.id),m.title)}　${badge(m.category)}</li>`).join('');
  return nav+panel('投标信息',summary,row.canEdit?action('tender-status','更新状态'):'')+
    workPanel(ctx,row,'task')+workPanel(ctx,row,'check')+
    `<div class="dual">${linkedFiles(ctx,row)}${panel('引用素材 · '+row.materials.length,sources?`<ul class="tender-files">${sources}</ul>`:empty('尚未引用素材'))}</div>`+
    panel('标书正文',plain(row.content,'暂无正文，可通过编辑导入 UTF-8 文本。'));
}

function drawTree(root,selected,interactive=false) {
  function node(n) {
    const text=`<span>${esc(n.title)}</span>${n.note?`<small>${esc(n.note)}</small>`:''}`;
    const box=interactive?`<button type="button" class="map-node" data-node="${esc(n.id)}" aria-pressed="${n.id===selected}">${text}</button>`:
      `<div class="map-node">${text}</div>`;
    return `<li>${box}${n.children.length?`<ul>${n.children.map(node).join('')}</ul>`:''}</li>`;
  }
  return `<ul class="tender-tree">${node(root)}</ul>`;
}

function editTree(ctx,row) {
  const tree=structuredClone(row.tree);
  const form=dialog(ctx,'编辑脑图',
    `<p class="subtle">选择节点后修改名称、备注和层级，保存后生成新版本。</p>
     <div class="map-canvas"></div><div class="map-tools"></div>`,
    ()=>ctx.api.patch(path.maps+'/'+row.id,{tree,version:row.version}),'保存脑图');
  if(!form)return;
  form.classList.add('map-editor');
  const canvas=form.querySelector('.map-canvas'),tools=form.querySelector('.map-tools');
  const error=form.querySelector('.form-error');
  let selected=tree;
  function locate(node,id,parents=[]) {
    if(node.id===id)return {node,parents};
    for(const child of node.children){
      const found=locate(child,id,[...parents,node]);
      if(found)return found;
    }
  }
  const focused=()=>canvas.querySelector('[aria-pressed="true"]');
  const draw=()=>{
    canvas.innerHTML=drawTree(tree,selected.id,true);
    focused().scrollIntoView({block:'nearest',inline:'nearest'});
  };
  function display() {
    const {parents}=locate(tree,selected.id),parent=parents.at(-1);
    const idx=parent?.children.indexOf(selected);
    const tool=(key,label,visible=true)=>visible?`<button type="button" class="button" data-operation="${key}">${label}</button>`:'';
    draw();
    tools.innerHTML=grid(
      field('nodeTitle','节点名称',selected.title,{required:true,attrs:'maxlength="120"'}),
      field('nodeNote','备注',selected.note,{attrs:'maxlength="500"'}))+
      `<div class="row-actions">${tool('child','添加子节点',parents.length<11)}${tool('sibling','添加同级',!!parent)}
        ${tool('up','上移',idx>0)}${tool('down','下移',!!parent&&idx<parent.children.length-1)}
        ${tool('promote','提升一级',parents.length>1)}${tool('nest','移入上一节点',idx>0&&parents.length<11)}
        ${tool('remove','删除分支',!!parent)}</div>`;
    error.textContent='';
  }
  const invalid=()=>!selected.title.trim();
  function verify() {
    if(!invalid())return true;
    error.textContent='请填写当前节点名称。';
    form.elements.nodeTitle.focus();
    return false;
  }
  canvas.onclick=e=>{
    const button=e.target.closest('[data-node]');
    if(button&&verify()){selected=locate(tree,button.dataset.node).node;display();}
  };
  tools.oninput=()=>{
    selected.title=form.elements.nodeTitle.value;
    selected.note=form.elements.nodeNote.value;
    draw();
  };
  tools.onclick=e=>{
    const op=e.target.dataset.operation;
    if(!op||!verify())return;
    const {parents}=locate(tree,selected.id),parent=parents.at(-1);
    const children=parent?.children,idx=children?.indexOf(selected);
    const newNode=()=>({id:crypto.getRandomValues(new Uint32Array(4)).join('-'),title:'新节点',note:'',children:[]});
    if(op==='child'){
      const node=newNode();
      selected.children.push(node);selected=node;
    } else if(op==='sibling'){
      selected=newNode();children.splice(idx+1,0,selected);
    } else if(op==='remove'){
      if(!window.confirm('删除该节点及其所有子节点？保存后生效。'))return;
      children.splice(idx,1);selected=parent;
    } else if(op==='promote'){
      children.splice(idx,1);
      const outer=parents.at(-2).children;
      outer.splice(outer.indexOf(parent)+1,0,selected);
    } else if(op==='nest'){
      children[idx-1].children.push(selected);children.splice(idx,1);
    } else {
      children.splice(idx,1);children.splice(idx+(op==='up'?-1:1),0,selected);
    }
    display();
    if(op==='child'||op==='sibling')form.elements.nodeTitle.select();
  };
  display();
}

function mindmap(ctx,row) {
  const current=row.selected===row.revision;
  ctx.actions['map-edit']=()=>editTree(ctx,row);
  ctx.actions['map-restore']=revision=>confirmChange(ctx,'恢复版本','将 V'+revision+' 的正文另存为最新版本，已有历史仍会保留。',async()=>{
    await ctx.api.patch(path.maps+'/'+row.id,{version:row.version,restoreRevision:Number(revision)});
    ctx.go(route('maps',row.id));
  });
  const toolbar=current?(row.canEdit?action('map-edit','编辑脑图'):''):
    link(route('maps',row.id),'返回最新版')+(row.canEdit?action('map-restore','恢复此版本',row.selected):'');
  const history=table(['正文版本','保存人','保存时间','操作'],row.versions.map(v=>[
    'V'+v.revision+(v.revision===row.revision?'（最新）':''),esc(v.author),esc(fmtDateTime(v.createdAt)),
    v.revision===row.selected?badge('正在查看','processing'):link(route('maps',row.id,{revision:v.revision}),'查看')
  ]));
  return panel('脑图 · V'+row.selected,(row.description?plain(row.description):'')+
    `<div class="map-canvas">${drawTree(row.tree)}</div>`,toolbar)+panel('版本历史',history);
}


async function settings(ctx) {
  const row=await ctx.api.get(path.settings);
  ctx.actions['tender-config']=()=>dialog(ctx,'解析与评分设置',
    check('extraction','启用正文解析',row.extraction)+check('scoring','启用自动评分',row.scoring),
    async v=>{await ctx.api.put(path.settings,{version:row.version,extraction:!!v.extraction,scoring:!!v.scoring});});
  return panel('本地处理开关',kv([['正文解析',row.extraction?'已启用':'已关闭'],['自动评分',row.scoring?'已启用':'已关闭']])+
    plain('解析功能从标书正文中摘录时间、联系、资格及验收条款。自动评分采用标书当前版本的关键词规则。两项功能都在本地执行，可分别关闭，人工评分和历史记录仍可使用。'),
    action('tender-config','修改设置'));
}

export async function tenders(ctx) {
  const allowed=Object.keys(names).filter(tab=>tab==='settings'?ctx.can('tender:config'):
    ctx.can('project:view')&&ctx.can(tab==='maps'?'mindmap:view':'tender:view'));
  if(!allowed.length)return empty('当前账号没有标书或脑图权限');
  const tab=ctx.q.tab||allowed[0];
  if(!allowed.includes(tab))return empty('没有当前页签的访问权限','',link('tenders','返回'));
  const nav=tabs(allowed.map(key=>[route(key),names[key],key]),tab);
  const top=head('标书与脑图','按项目管理投标资料和脑图版本。')+nav;
  if(tab==='settings')return top+await settings(ctx);
  const projects=await ctx.api.get('/projects');
  if(!projects.length)return top+empty('暂无可用项目','请先创建或加入一个项目。',ctx.has('projects')?link('projects','项目管理'):'');
  if(!ctx.q.id)return top+await listing(ctx,tab,projects);
  const endpoint=path[tab]+'/'+encodeURIComponent(ctx.q.id);
  const row=await ctx.api.get(endpoint+(tab==='maps'&&ctx.q.revision?'?'+query({revision:ctx.q.revision}):''));
  ctx.actions['edit-'+tab]=()=>editor(ctx,tab,projects,row);
  ctx.actions['archive-'+tab]=()=>confirmChange(ctx,'归档'+title[tab],'归档后「'+row.title+'」将从工作台移除。',async()=>{
    await ctx.api.post(endpoint+'/archive',{version:row.version});
    ctx.go(route(tab));
    return '已归档';
  });
  const actions=link(route(tab),'返回列表','button')+(row.canEdit?
    btn('archive-'+tab,'归档','','button danger')+btn('edit-'+tab,tab==='maps'?'编辑信息':'编辑'+title[tab]):'');
  const heading=head(row.title,row.projectName+'　·　'+row.author+' 创建　·　'+fmtDateTime(row.updatedAt)+' 更新',actions);
  return nav+heading+(tab==='maps'?mindmap(ctx,row):tab==='materials'?
    panel('素材正文 · '+row.category,plain(row.content))+linkedFiles(ctx,row):tenderDetail(ctx,row));
}
