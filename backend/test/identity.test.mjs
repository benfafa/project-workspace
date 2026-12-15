import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cluster } from './cluster.mjs';
import { migrate } from '../dist/database.js';
import { createAdmin } from '../dist/identity.js';
import { createApp } from '../dist/app.js';

test('从空库建立独立组织与授权体系', async t => {
  const pg = await cluster();
  t.after(async () => pg.close());
  const {pool} = pg;
  await migrate(pool);
  const app = await createApp(pool);
  t.after(async () => app.close());
  const request = async (who,method,path,payload,status=200) => {
    const result = await app.inject({method,url:'/api/v1'+path,payload,
      headers:who ? {cookie:who.cookie,'x-csrf-token':who.csrfToken} : {}});
    const {data,message}=result.json();
    assert.equal(result.statusCode,status,method+' '+path+' '+message);
    return {data,cookie:result.headers['set-cookie']};
  };
  const login = async (username,password) => {
    const r = await request(null,'POST','/auth/login',{username,password});
    assert.match(r.cookie,/HttpOnly/);
    return {...r.data,cookie:r.cookie.split(';')[0]};
  };
  const adminPassword='initial-only-123';
  await t.test('首管串行化、迁移幂等，系统定义以外没有初始数据',async()=>{
    const tables=['accounts','departments','members','projects','tasks','affairs','field_definitions'];
    for(const name of tables) assert.equal((await pool.query('SELECT 1 FROM '+name)).rowCount,0);
    const init=()=>createAdmin(pool,'owner',adminPassword,'管理员');
    const results=await Promise.allSettled([init(),init()]);
    assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
    assert.equal((await pool.query('SELECT 1 FROM members')).rowCount,1);
    assert.deepEqual(await migrate(pool),[]);
  });

  const admin=await login('owner',adminPassword);
  const api=async (method,path,body,status)=>(await request(admin,method,path,body,status)).data;
  const dept=await api('POST','/departments',{name:'研发部'});
  const member=await api('POST','/team/members',{departmentId:dept.id,name:'成员',username:'employee',password:'test-case-123'});
  const person=await login('employee','test-case-123');
  const other=await api('POST','/team/members',{name:'交接人'});

  await t.test('部门不能成环，创建账号与成员是一个事务，菜单和接口权限分开校验',async()=>{
    const sub=await api('POST','/departments',{name:'一组',parentId:dept.id});
    await api('PATCH','/departments/'+dept.id,{parentId:sub.id},409);
    await api('POST','/team/members',{name:'重复',username:'EMPLOYEE',password:'long-enough'},409);
    assert.equal((await api('GET','/team/members')).length,3);
    await request(null,'GET','/me',undefined,401);
    await request({...admin,csrfToken:'incorrect'},'POST','/departments',{name:'错误'},403);
    await request(person,'GET','/admin/config',undefined,403);
    await request(person,'POST','/accounts',{memberId:other.id,roleCode:'admin'},403);
    await request(person,'GET','/admin/audit',undefined,403);
    await api('PATCH','/accounts/'+admin.user.id,{enabled:false},409);
    assert.equal((await request(person,'GET','/team/members')).data.some(m=>m.username || m.accountId),false);
  });

  await t.test('角色授权、账号开通、停用后会话失效、强制修改初始密码',async()=>{
    const role=await api('POST','/roles',{code:'inspector',name:'巡查员',dataScope:'department',menus:['dashboard'],actions:['project:view']});
    const account=await api('POST','/accounts',{memberId:other.id,username:'reader',password:'reader-pass-123',roleCode:role.code});
    const reader=await login('reader','reader-pass-123');
    assert.equal(reader.scope,'department');
    assert.deepEqual(reader.actions,['project:view']);
    await api('PATCH','/roles/'+role.code,{dataScope:'self',actions:[]});
    const me=(await request(reader,'GET','/me')).data;
    assert.deepEqual(me.actions,[]);
    assert.equal(me.scope,'self');
    await api('PATCH','/accounts/'+account.id,{enabled:false});
    await request(reader,'GET','/me',undefined,401);
    await request(null,'POST','/auth/login',{username:'reader',password:'reader-pass-123'},401);
    await api('PATCH','/accounts/'+account.id,{enabled:true,roleCode:'member'});
    await api('POST','/accounts/'+account.id+'/reset-password',{password:'reader-temp-password'});
    const reset=await login('reader','reader-temp-password');
    assert.ok(reset.user.mustChangePassword);
    await request(reset,'GET','/projects',undefined,403);
    await request(reset,'POST','/me/change-password',{oldPassword:'reader-temp-password',newPassword:'reader-new-password'});
    await request(reset,'GET','/me',undefined,401);
    const updated=await login('reader','reader-new-password');
    assert.equal(updated.user.mustChangePassword,false);
    await request(updated,'POST','/auth/logout',{});
    await request(updated,'GET','/me',undefined,401);
  });

  await t.test('配置冲突检测、字典和字段定义校验、菜单即时生效',async()=>{
    const {version}=await api('GET','/admin/config');
    const config=await api('PUT','/admin/config',{version,
      settings:{workspaceName:'验收团队'},menus:[{key:'search',enabled:false}],
      dictionaries:{category:[{label:'内部',value:'internal'}]},
      customFields:[{objectType:'project',key:'department',type:'select',label:'归属',options:['业务部','技术部'],required:true}]});
    await api('PUT','/admin/config',{version,settings:{workspaceName:'过期版本'}},409);
    assert.equal(config.dictionaries.category[0].label,'内部');
    const me=(await request(person,'GET','/me')).data;
    assert.equal(me.settings.workspaceName,'验收团队');
    assert.ok(!me.menus.includes('search'));
    await api('POST','/projects',{name:'无归属项目'},400);
    await api('POST','/projects',{name:'错误选项',customFields:{department:'不存在'}},400);
  });

  await t.test('离职交接原子更新，保留历史数据，登录会话即时失效',async()=>{
    const p=await api('POST','/projects',{name:'交接',managerId:member.id,customFields:{department:'业务部'}});
    const task=await api('POST','/tasks',{projectId:p.id,title:'任务',assigneeId:member.id});
    const affair=await api('POST','/affairs',{title:'事务',assigneeId:member.id,startDate:'2026-12-01'});
    await api('POST','/projects/'+p.id+'/milestones',{name:'里程碑',ownerId:member.id});
    const base='/team/members/'+member.id;
    assert.deepEqual(await api('GET',base+'/offboarding-preview'),{tasks:1,projects:1,milestones:1,affairs:1});
    await api('POST',base+'/offboard',{},409);
    await request(person,'GET','/me');
    await api('POST',base+'/offboard',{successorId:other.id});
    assert.equal((await api('GET','/projects/'+p.id)).managerId,other.id);
    assert.equal((await api('GET','/tasks/'+task.id)).assigneeId,other.id);
    assert.equal((await api('GET','/projects/'+p.id+'/milestones'))[0].ownerId,other.id);
    assert.equal((await api('GET','/affairs?scope=all')).find(a=>a.id===affair.id).assigneeId,other.id);
    await request(person,'GET','/me',undefined,401);
    await api('PATCH','/accounts/'+member.accountId,{enabled:true},409);
    const audit=await api('GET','/admin/audit');
    assert.ok(audit.some(e=>e.action==='member.offboard'));
    assert.doesNotMatch(JSON.stringify(audit),/reader-temp-password|initial-only-123|test-case-123/);
  });
});
