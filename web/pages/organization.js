import {
  badge, btn, check, checks, confirmChange, dialog, empty, esc, field, filter, filters, fmtDateTime,
  grid, head, input, kv, link, named, panel, scopes, select, table, tabs
} from '../core.js';

const action = (name,label,value,danger=false) => btn(name,label,value,danger?'link danger':'link');
const controls = (...buttons) => '<div class="row-actions">'+buttons.filter(Boolean).join('')+'</div>';
const note = text => '<p class="org-hint">'+esc(text)+'</p>';
const title = (name,secondary) => '<strong>'+esc(name)+'</strong>'+(secondary?'<div class="org-caption">'+esc(secondary)+'</div>':'');
const enabled = value => value ? badge('已启用','success') : badge('已停用');
const byId = (rows,id) => rows.find(row=>row.id===id);
const nameField = (name,label,value) => field(name,label,value,{required:true,attrs:'maxlength="100"'});
const keyField = (name,label,value) => field(name,label,value,{
  required:true,placeholder:'以字母开头，可包含数字、点、短横线、下划线',attrs:'maxlength="80"'
});
const passwordField = required => field('password','初始密码','',{
  type:'password',required,placeholder:'8 至 128 个字符',attrs:'minlength="8" maxlength="128" autocomplete="new-password"'
});
const roleChoices = roles => roles.map(r=>[r.code,r.name]);
const saveConfig = (ctx,config,changes) => ctx.api.put('/admin/config',{version:config.version,...changes});
const searchMatch = (row,q) => !q || [row.name,row.username,row.email,row.jobTitle,row.departmentName]
  .some(value=>value?.toLowerCase().includes(q.trim().toLowerCase()));

function credentials(roles,required) {
  return grid(
    field('username','登录账号','',{required,attrs:'autocomplete="off" minlength="2" maxlength="64"'}),
    passwordField(required),select('roleCode','角色',roleChoices(roles),'member',true),
    check('mustChangePassword','首次登录须修改密码')
  );
}

function provision(ctx,roles,available,current) {
  dialog(ctx,'开通账号',select('memberId','在职成员',[['','请选择成员'],...named(available)],current,true)+
    credentials(roles,true),async data=>{
    await ctx.api.post('/accounts',{...data,mustChangePassword:!!data.mustChangePassword});
    return '账号已开通';
  },'开通账号');
}

function editMember(ctx,depts,roles,row={}) {
  const create=!row.id;
  const account=create && ctx.can('admin:users');
  const details=grid(nameField('name','姓名',row.name),
    select('departmentId','所属部门',[['','暂未分配'],...named(depts)],row.departmentId||ctx.q.departmentId),
    field('jobTitle','岗位',row.jobTitle),field('level','职级',row.level))+
    field('email','电子邮箱',row.email,{type:'email',attrs:'maxlength="254"'});
  dialog(ctx,create?'新增成员':'编辑成员',details+(account?
    '<fieldset><legend>同时开通账号（可选）</legend>'+note('账号和密码都留空时，仅创建团队成员。')+credentials(roles,false)+'</fieldset>':''),
    async data=>{
      if(account) {
        if(!!data.username!==!!data.password)throw Error('同时填写登录账号和初始密码，或将两项都留空。');
        data.mustChangePassword=!!data.mustChangePassword;
      }
      if(create){
        await ctx.api.post('/team/members',data);
        if(Object.keys(ctx.q).length)ctx.go('team');
      }
      else await ctx.api.patch('/team/members/'+row.id,data);
      return create?(data.username?'成员和账号已创建':'已新增成员'):'已更新成员资料';
    },create?'创建':'保存');
}

function editDepartment(ctx,depts,row={}) {
  const choices=depts.filter(item=>item.id!==row.id);
  dialog(ctx,row.id?'编辑部门':'新增部门',nameField('name','部门名称',row.name)+
    select('parentId','上级部门',[['','顶级部门'],...named(choices)],row.parentId),async data=>{
    if(row.id) await ctx.api.patch('/departments/'+row.id,data);
    else {
      await ctx.api.post('/departments',data);
      ctx.go('team?tab=departments');
    }
    return row.id?'已更新部门':'已新增部门';
  });
}

async function offboard(ctx,members,id) {
  const row=byId(members,id);
  const path='/team/members/'+id;
  const counts=await ctx.api.get(path+'/offboarding-preview');
  const needSuccessor=Object.values(counts).some(Boolean);
  const choices=members.filter(m=>m.status==='active'&&m.id!==id)
    .map(m=>[m.id,[m.name,m.departmentName,m.username].filter(Boolean).join(' · ')]);
  dialog(ctx,'办理离职 · '+row.name,
    note('确认后将停用账号并注销所有会话。历史记录保留，未完成的工作将移交给交接人。')+
    kv([['负责项目',counts.projects],['里程碑',counts.milestones],['未完成任务',counts.tasks],['未完成事务',counts.affairs],
      ['进行中测试计划',counts.qaPlans??0],['未关闭缺陷',counts.qaDefects??0],
      ['未定案标书',counts.tenders??0],['标书任务与检查项',counts.tenderTasks??0]])+
    (needSuccessor?note('交接人会加入相关项目，现有角色权限保持不变。请确认交接人能处理相应工作。'):'')+
    (needSuccessor?select('successorId','交接人',[['','请选择在职成员'],...choices],'',true):note('没有待移交的工作。')),
    async data=>{
      await ctx.api.post(path+'/offboard',data);
      return '已办理离职';
    },'确认离职');
}

export async function team(ctx) {
  const accounts=ctx.can('admin:users');
  const [members,depts,roles]=await Promise.all([
    ctx.api.get('/team/members'),ctx.api.get('/departments'),accounts?ctx.api.get('/roles'):[]
  ]);
  const departments=ctx.q.tab==='departments';
  const active=members.filter(m=>m.status==='active');
  const manage=ctx.can('department:manage');
  const access=accounts&&ctx.has('admin-center');
  const header=head('团队管理',active.length+' 人在职 · '+depts.length+' 个部门',
    (manage?btn('new-department','新增部门'):'')+
    (ctx.can('member:create')?btn('new-member','新增成员','','button primary'):''));
  const nav=tabs([['team','团队成员','members'],['team?tab=departments','部门','departments'],
    ...(access?[['admin-center?tab=accounts','账号管理','accounts']]:[])],departments?'departments':'members');
  Object.assign(ctx.actions,{
    'new-member':()=>editMember(ctx,depts,roles),
    'edit-member':id=>editMember(ctx,depts,roles,byId(members,id)),
    'new-department':()=>editDepartment(ctx,depts),
    'edit-department':id=>editDepartment(ctx,depts,byId(depts,id)),
    'offboard':id=>offboard(ctx,members,id),
    'new-account':id=>provision(ctx,roles,active.filter(m=>!m.accountId),id)
  });
  if(departments){
    const rows=depts.map(d=>[
      title(d.name),esc(byId(depts,d.parentId)?.name||'—'),
      link('team?departmentId='+d.id,active.filter(m=>m.departmentId===d.id).length+' 人'),
      ...(manage?[action('edit-department','编辑',d.id)]:[])
    ]);
    return header+nav+panel('部门列表',table(['部门','上级部门','直属在职成员',...(manage?['操作']:[])],rows,
      empty('暂无部门',manage?'新增部门后，可在成员资料中分配部门。':'')));
  }
  const {q,status,departmentId}=ctx.q;
  const list=members.filter(m=>(!status||m.status===status)&&(!departmentId||m.departmentId===departmentId)&&searchMatch(m,q));
  const bar=filters(input(q,'搜索姓名、岗位或账号')+
    filter('departmentId','部门',[['','全部部门'],...named(depts)],departmentId)+
    filter('status','状态',[['','全部状态'],['active','在职'],['left','离职']],status),'team');
  const edit=ctx.can('member:edit'),leave=ctx.can('member:delete');
  const operations=edit||leave||accounts;
  const rows=list.map(m=>[
    title(m.name,m.email),esc(m.departmentName||'未分配'),esc([m.jobTitle,m.level].filter(Boolean).join(' · ')||'—'),
    m.status==='active'?badge('在职','success'):badge('离职'),
    ...(accounts?[m.accountId?title(m.username,m.roleName+(m.enabled?'':' · 已停用')):'未开通']:[]),
    ...(operations?[m.status==='left'?'—':controls(
      edit&&action('edit-member','编辑',m.id),
      accounts&&!m.accountId&&action('new-account','开通账号',m.id),
      access&&m.accountId&&link('admin-center?tab=accounts&q='+encodeURIComponent(m.username),'账号'),
      leave&&m.id!==ctx.user.memberId&&action('offboard','离职',m.id,true))]:[])
  ]);
  return header+nav+panel('成员名册 · '+rows.length,bar+
    table(['成员','部门','岗位与职级','状态',...(accounts?['账号与角色']:[]),...(operations?['操作']:[])],rows,
      empty('没有符合条件的成员','请更换筛选条件。')));
}

async function accountPage(ctx) {
  const [accounts,members,roles]=await Promise.all([
    ctx.api.get('/accounts'),ctx.api.get('/team/members'),ctx.api.get('/roles')
  ]);
  const available=members.filter(m=>m.status==='active'&&!m.accountId);
  ctx.actions['new-account']=()=>provision(ctx,roles,available,'');
  ctx.actions['edit-account']=id=>{
    const account=byId(accounts,id);
    dialog(ctx,'账号设置 · '+account.username,
      select('roleCode','角色',roleChoices(roles),account.roleCode,true)+check('enabled','允许登录',account.enabled)+
      note('停用账号或更改角色后，该账号需要重新登录。'),async data=>{
        await ctx.api.patch('/accounts/'+id,{roleCode:data.roleCode,enabled:!!data.enabled});
        return '账号已更新';
      });
  };
  ctx.actions['reset-password']=id=>dialog(ctx,'重置密码 · '+byId(accounts,id).username,
    passwordField(true)+note('该账号将立即退出，下一次登录时须设置新密码。'),async data=>{
      await ctx.api.post('/accounts/'+id+'/reset-password',data);
      return '已重置密码';
    },'重置密码');
  const rows=accounts.filter(a=>searchMatch(a,ctx.q.q)).map(a=>[
    title(a.username,a.name),esc(a.departmentName||'未分配'),esc(a.roleName),enabled(a.enabled),
    a.mustChangePassword?badge('待改密','warning'):'—',
    a.id===ctx.user.id?badge('当前账号','processing'):a.status==='left'?badge('已离职'):
      controls(action('edit-account','设置',a.id),action('reset-password','重置密码',a.id))
  ]);
  return panel('账号列表 · '+rows.length,
    filters(input(ctx.q.q,'搜索账号或姓名'),'admin-center?tab=accounts')+
    table(['账号与姓名','部门','角色','状态','初始密码','操作'],rows,empty('没有符合条件的账号')),
    available.length?btn('new-account','开通账号','','button primary'):
      ctx.has('team')?link('team','管理团队成员'):'');
}

function rolesPage(ctx,config) {
  const {roles,menus,permissions}=config;
  const edit=code=>{
    const role=roles.find(r=>r.code===code);
    dialog(ctx,role?'编辑角色':'新增角色',
      grid(nameField('name','角色名称',role?.name),select('dataScope','数据范围',scopes,role?.dataScope||'self',true))+
      checks('menus','可见菜单',menus.map(m=>[m.key,m.name+(m.enabled?'':'（已停用）')]),role?.menus||['dashboard'])+
      checks('actions','操作权限',permissions.map(p=>[p.key,p.name]),role?.actions)+
      note('菜单控制页面入口，操作权限决定可执行的操作。修改会对所有使用该角色的账号生效。'),
      async ({name,dataScope},form)=>{
        const selected=new FormData(form);
        const menus=selected.getAll('menus'),actions=selected.getAll('actions');
        if(!menus.some(key=>config.menus.some(m=>m.enabled&&m.key===key)))throw Error('至少选择一项已启用的菜单。');
        const body={name,dataScope,menus,actions};
        if(role)await ctx.api.patch('/roles/'+role.code,body);
        else await ctx.api.post('/roles',body);
        return '角色已保存';
      });
  };
  ctx.actions['edit-role']=edit;
  const rows=roles.map(r=>[title(r.name,r.builtIn?'系统内置':'自定义'),esc(scopes[r.dataScope]),
    r.menus.length+' 项',r.actions.length+' 项',
    r.code==='admin'?badge('受保护'):r.code===ctx.user.roleCode?badge('当前角色'):action('edit-role','编辑授权',r.code)]);
  return panel('角色与授权',table(['角色','数据范围','菜单','权限','操作'],rows),
    btn('edit-role','新增角色','','button primary'));
}

function menusPage(ctx,config) {
  ctx.actions['edit-menu']=key=>{
    const row=config.menus.find(m=>m.key===key);
    const locked=['dashboard','admin-center'].includes(key);
    dialog(ctx,'编辑菜单 · '+row.name,
      grid(nameField('name','菜单名称',row.name),
        field('sortOrder','组内排序',row.sortOrder,{type:'number',required:true,attrs:'min="0" max="99999"'}))+
      (locked?note('该入口受保护，不能停用。'):check('enabled','启用菜单',row.enabled))+
      note('菜单启停对所有角色生效，已有的操作权限将保留。'),async data=>{
        await saveConfig(ctx,config,{menus:[{key,name:data.name,sortOrder:Number(data.sortOrder),enabled:locked||!!data.enabled}]});
        return '菜单已更新';
      });
  };
  return panel('菜单管理',table(['菜单','标识','排序','状态','操作'],config.menus.map(m=>[
    title(m.name),esc(m.key),m.sortOrder,enabled(m.enabled),action('edit-menu','编辑',m.key)
  ])));
}

const groups={'project-status':'项目状态','task-status':'任务状态','affair-status':'事务状态',priority:'优先级'};
function dictionaryPage(ctx,config) {
  const dict=config.dictionaries;
  const current=Object.hasOwn(dict,ctx.q.group)?ctx.q.group:Object.keys(dict)[0];
  const values=dict[current]||[];
  ctx.actions['edit-dictionary']=index=>{
    const item=index===''?null:values[Number(index)];
    const builtin=Object.hasOwn(groups,current);
    dialog(ctx,item?'编辑字典项':'新增字典项',
      (item?note('字典值为 '+item.value):keyField('group','字典标识',builtin?'':current)+nameField('value','字典值',''))+
      nameField('label','显示名称',item?.label)+check('enabled','启用选项',item?.enabled??true)+
      note(builtin&&item?'内置字典仅支持调整显示名称和选项可见性。':'自定义字典不会增加项目或任务的流程状态。'),async data=>{
        const group=item?current:data.group;
        if(!item&&Object.hasOwn(groups,group))throw Error('内置流程不支持新增状态，请使用其他字典标识。');
        const next=Object.hasOwn(dict,group)?[...dict[group]]:[];
        const change={...(item||{value:data.value}),label:data.label,enabled:!!data.enabled};
        if(item)next[Number(index)]=change;
        else next.push(change);
        if(builtin&&item&&!next.some(i=>i.enabled))throw Error('请至少保留一个可用选项。');
        await saveConfig(ctx,config,{dictionaries:{[group]:next}});
        if(group!==current)ctx.go('admin-center?tab=dictionaries&group='+encodeURIComponent(group));
        return '字典已更新';
      });
  };
  const selectGroup=filter('group','字典',Object.keys(dict).map(key=>[key,groups[key]||key]),current);
  return panel('数据字典',filters(selectGroup,'admin-center?tab=dictionaries')+
    table(['字典值','显示名称','状态','操作'],values.map((item,i)=>[
      esc(item.value),esc(item.label),enabled(item.enabled),action('edit-dictionary','编辑',i)
    ])),btn('edit-dictionary','新增字典项'));
}

function settingsPage(ctx,config) {
  ctx.actions['edit-settings']=()=>dialog(ctx,'工作区设置',
    nameField('workspaceName','工作区名称',config.settings.workspaceName),async settings=>{
      await saveConfig(ctx,config,{settings});
      return '工作区设置已更新';
    });
  return panel('工作区设置',kv([['工作区名称',config.settings.workspaceName],['配置版本',config.version]]),btn('edit-settings','编辑'));
}

const auditLabels={
  'mcp.settings':'修改 MCP 审批策略','mcp.execute':'执行已授权操作','mcp.issue':'签发 MCP 令牌','mcp.revoke':'撤销 MCP 令牌','mcp.read':'MCP 读取请求',
  'mcp.preview':'AI 操作预览','mcp.approve':'人工授权 AI 操作','mcp.confirm':'AI 提交批量任务',
  'admin.bootstrap':'创建首位管理员','auth.failed':'登录失败','auth.login':'登录','auth.logout':'退出',
  'auth.change-password':'修改密码','account.create':'开通账号','account.update':'修改账号',
  'account.reset-password':'重置密码','member.create':'创建成员','member.update':'修改成员',
  'member.offboard':'办理离职','role.create':'新增角色','role.update':'更新授权','config.update':'修改系统配置',
  'department.create':'新增部门','department.update':'调整部门'
};
async function auditPage(ctx) {
  const page=Math.max(1,Number.parseInt(ctx.q.page,10)||1),size=30;
  const items=await ctx.api.get('/admin/audit?limit='+(size+1)+'&offset='+((page-1)*size));
  const pager=controls(page>1&&link(ctx.url({page:page-1}),'上一页'),'第 '+page+' 页',
    items.length>size&&link(ctx.url({page:page+1}),'下一页'));
  const rows=items.slice(0,size).map(item=>[
    esc(fmtDateTime(item.at)),esc(item.actorName||'系统')+(item.detail?.source==='mcp'?' · MCP':''),esc(auditLabels[item.action]||item.action),
    '<details class="org-log"><summary>'+esc(item.target)+'</summary><pre>'+esc(JSON.stringify(item.detail,null,2))+'</pre></details>'
  ]);
  return panel('操作审计',table(['操作时间','操作人','操作','对象与详情'],rows),pager);
}

export async function admin(ctx) {
  const entries=[
    ['accounts','账号管理','admin:users',accountPage],['roles','角色授权','admin:roles',rolesPage],
    ['menus','菜单管理','admin:menus',menusPage],['dictionaries','数据字典','admin:dicts',dictionaryPage],
    ['settings','系统设置','admin:config',settingsPage],['audit','操作审计','admin:audit',auditPage]
  ].filter(([, ,permission])=>ctx.can(permission));
  const header=head('管理中心','',ctx.has('work-item-config')?link('work-item-config','工作项配置','button'):'');
  if(!entries.length||!ctx.can('admin:access'))return header+empty('没有可用的管理权限');
  const [tab,,,render]=entries.find(([key])=>key===ctx.q.tab)||entries[0];
  const config=['accounts','audit'].includes(tab)?null:await ctx.api.get('/admin/config');
  return header+tabs(entries.map(([key,label])=>['admin-center?tab='+key,label,key]),tab)+await render(ctx,config);
}

const types={text:'单行文本',textarea:'多行文本',number:'数字',date:'日期',select:'单选下拉',checkbox:'复选框'};
export async function fields(ctx) {
  const objectType=ctx.q.type==='task'?'task':'project';
  const label=objectType==='task'?'任务':'项目';
  if(!ctx.can('admin:access')||!ctx.can('admin:config'))return empty('没有字段配置权限');
  const config=await ctx.api.get('/admin/config');
  const all=config.customFields;
  ctx.actions['edit-field']=index=>{
    const row=index===''?null:all[Number(index)];
    const form=dialog(ctx,(row?'编辑':'新增')+label+'字段',
      grid(nameField('label','显示名称',row?.label),
        row?field('key','字段标识',row.key,{attrs:'readonly'}):keyField('key','字段标识',''))+
      select('type','字段类型',types,row?.type,true)+
      field('options','下拉选项（每行一个）',row?.options.join('\n'),{type:'textarea'})+
      grid(check('enabled','启用字段',row?.enabled??true),check('required','必填',row?.required))+
      note('已有数据的字段可停用，保留历史值。字段启用后将出现在'+label+'的新增与编辑表单中。'),
      async data=>{
        const updated={objectType,key:data.key,type:data.type,label:data.label,enabled:!!data.enabled,required:!!data.required,
          options:data.type==='select'?data.options.split('\n').map(v=>v.trim()).filter(Boolean):[]};
        const next=[...all];
        if(row)next[Number(index)]=updated;
        else next.push(updated);
        await saveConfig(ctx,config,{customFields:next});
        return '自定义字段已保存';
      });
    if(!form)return;
    const type=form.elements.namedItem('type');
    type.onchange=()=>{form.elements.namedItem('options').closest('.field').hidden=type.value!=='select';};
    type.onchange();
  };
  ctx.actions['remove-field']=index=>{
    const row=all[Number(index)];
    confirmChange(ctx,'删除字段','确认删除“'+row.label+'”？已用于记录的字段只能停用。',async()=>{
      await saveConfig(ctx,config,{customFields:all.filter(item=>item!==row)});
      return '字段已删除';
    });
  };
  const rows=all.flatMap((row,i)=>row.objectType!==objectType?[]:[[
    title(row.label,row.key),esc(types[row.type]),row.required?'必填':'选填',enabled(row.enabled),
    controls(action('edit-field','编辑',i),action('remove-field','删除',i,true))
  ]]);
  return head('工作项配置','为项目和任务表单添加团队需要的字段。',btn('edit-field','新增字段','','button primary'))+
    tabs([['work-item-config','项目字段','project'],['work-item-config?type=task','任务字段','task']],objectType)+
    panel(label+'自定义字段',table(['字段与标识','类型','填写要求','状态','操作'],rows,
      empty('暂无'+label+'自定义字段','可添加单行文本、数字、日期或下拉选项等字段。')));
}
