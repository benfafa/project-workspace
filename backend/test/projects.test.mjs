import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';

test('项目、里程碑、三级任务与访问范围',async t=>{
  const pg=await cluster();
  let app;
  t.after(async()=>{try{await app?.close();}finally{await pg.close();}});
  const password=randomBytes(16).toString('hex');
  await migrate(pg.pool);
  await createAdmin(pg.pool,'manager',password,'管理员');
  app=await createApp(pg.pool);
  async function login(username){
    const result=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username,password}});
    assert.equal(result.statusCode,200);
    const {user,csrfToken}=result.json().data;
    const headers={cookie:result.headers['set-cookie'].split(';')[0],'x-csrf-token':csrfToken};
    async function send(method,path,payload){
      return app.inject({method,url:'/api/v1'+path,payload,headers});
    }
    async function request(method,path,payload,status=200){
      const response=await send(method,path,payload);
      const {data,message}=response.json();
      assert.equal(response.statusCode,status,method+' '+path+' '+message);
      return data;
    }
    return Object.assign(request,{send,id:user.memberId});
  }
  const admin=await login('manager');
  const person=await admin('POST','/team/members',{username:'tester',name:'开发人员',roleCode:'member',password});
  const employee=await login('tester');
  const outsider=await admin('POST','/team/members',{name:'非项目成员'});
  const project=await admin('POST','/projects',{name:'一号项目',code:'P-ONE',budget:21.123456,memberIds:[person.id]});
  const other=await admin('POST','/projects',{name:'二号项目'});
  const path='/projects/'+project.id;
  const create=(title,values={},status=200)=>admin('POST','/tasks',{title,projectId:project.id,...values},status);
  const taskUrl=row=>'/tasks/'+row.id;

  await t.test('编号去重、预算换算、成员权限和冲突处理',async()=>{
    assert.equal(project.budget,21.123456);
    assert.equal((await pg.pool.query('SELECT budget FROM projects WHERE id=$1',[project.id])).rows[0].budget,'211234.56');
    await admin('POST','/projects',{name:'重复编号',code:'p-one'},409);
    await admin('POST','/projects',{name:'错误预算',budget:-1},400);
    assert.equal((await employee('GET',path)).budget,undefined);
    await employee('PATCH',path,{version:1,name:'无法改名'},403);
    await admin('PATCH',path,{version:1,startDate:'2028-04-02',endDate:'2028-04-01'},400);
    const changed=await admin('PATCH',path,{version:1,priority:'high'});
    assert.equal(changed.version,2);
    assert.equal(changed.budget,project.budget);
    await admin('PATCH',path,{version:1,status:'testing'},409);
    await admin('DELETE',path+'/members/'+admin.id,undefined,409);
    await create('未加入项目的负责人',{assigneeId:outsider.id},400);
    await employee('POST','/tasks',{title:'擅自派发',projectId:project.id,assigneeId:admin.id},403);
    await employee('POST','/tasks',{title:'擅自加人',projectId:project.id,participantIds:[admin.id]},403);
  });

  await t.test('里程碑负责人与版本发布，跨项目访问不命中',async()=>{
    const milestones=path+'/milestones',versions=path+'/versions';
    const name='功能冻结';
    await admin('POST',milestones,{name,ownerId:outsider.id},400);
    const m=await admin('POST',milestones,{name,ownerId:person.id,startDate:'2028-02-01',endDate:'2028-02-29'});
    assert.equal(m.owner,'开发人员');
    await admin('DELETE',path+'/members/'+person.id,undefined,409);
    assert.equal((await employee('GET',milestones))[0].id,m.id);
    await admin('PATCH','/projects/'+other.id+'/milestones/'+m.id,{version:m.version,status:'completed'},404);
    const changed=await admin('PATCH',milestones+'/'+m.id,{version:m.version,status:'completed'});
    assert.equal(changed.endDate,'2028-02-29');
    assert.equal(changed.version,2);
    await admin('PATCH',milestones+'/'+m.id,{version:m.version,status:'pending'},409);
    const release=await admin('POST',versions,{name:'v1',releaseDate:'2028-03-05'});
    await admin('POST',versions,{name:'v1'},409);
    assert.equal((await admin('PATCH',versions+'/'+release.id,{status:'released',version:1})).status,'released');
    for(const [url,row] of [[versions,release],[milestones,m]]){
      await employee('DELETE',url+'/'+row.id,undefined,403);
      await admin('DELETE',url+'/'+row.id);
      assert.deepEqual(await admin('GET',url),[]);
    }
  });

  const parent=await create('系统验收',{assigneeId:employee.id,estimatedHours:1.25,storyPoints:2.5});
  const sub=await create('浏览器',{parentId:parent.id,assigneeId:employee.id});
  const leaf=await create('移动端',{parentId:sub.id,assigneeId:employee.id});
  const otherTask=await create('跨项目',{projectId:other.id});
  await t.test('层级、父子关系、成员统计与过滤分页',async()=>{
    assert.equal(leaf.taskId,parent.id);
    assert.equal(leaf.subTaskId,sub.id);
    assert.equal(leaf.level,'minitask');
    assert.equal(parent.estimatedHours,1.25);
    assert.equal(parent.storyPoints,2.5);
    await create('第四级',{parentId:leaf.id},400);
    await create('跨项目',{parentId:otherTask.id},400);
    await create('依赖其他项目',{dependencies:[otherTask.id]},400);
    const detail=await employee('GET',taskUrl(parent));
    assert.equal(detail.subTaskItems[0].miniTasks[0].id,leaf.id);
    const row=(await employee('GET',path+'/members/overview')).find(r=>r.id===employee.id);
    assert.deepEqual([row.tasks,row.subTasks,row.miniTasks,row.total],[1,1,1,3]);
    const page=await employee('GET','/tasks?page=2&pageSize=2&scope=mine');
    assert.equal(page.total,3);
    assert.equal(page.items[0].id,parent.id);
    await employee('GET','/tasks?page=0',undefined,400);
    await admin('DELETE',path+'/members/'+employee.id,undefined,409);
    await admin('POST',taskUrl(parent)+'/archive',{version:1},409);
  });

  await t.test('并发修改只写入一次，状态历史及讨论权限一致',async()=>{
    const url=taskUrl(sub);
    const responses=await Promise.all(['submitted','reviewing'].map(status=>
      employee.send('PUT',url+'/status',{version:sub.version,status})));
    assert.deepEqual(responses.map(r=>r.statusCode).sort(),[200,409]);
    assert.equal((await admin('GET','/tasks/board')).review[0].id,sub.id);
    const comment=await employee('POST',url+'/discussions',{content:'已验收',category:'note'});
    const detail=await admin('GET',url);
    assert.equal(detail.discussions[0].user,'开发人员');
    assert.equal(detail.events.filter(e=>e.action==='task.status_changed').length,1);
    assert.equal(detail.events.find(e=>e.action==='task.status_changed').detail.previousStatus,'pending');
    const second=await admin('POST',url+'/discussions',{content:'收到'});
    await employee('DELETE',url+'/discussions/'+second.id,undefined,404);
    await employee('DELETE',url+'/discussions/'+comment.id);
    assert.equal((await employee('GET',url)).discussions.length,1);
    const done=await admin('PUT',url+'/status',{version:detail.version,column:'done'});
    assert.equal(done.progress,100);
    const reopened=await admin('PUT',url+'/status',{version:done.version,column:'todo'});
    assert.equal(reopened.progress,0);
  });

  await t.test('依赖循环在并发提交时也不能写入，失败后原任务不变',async()=>{
    const [a,b,c]=await Promise.all(['甲','乙','丙'].map(title=>create(title)));
    const writes=await Promise.all([a,b].map((item,index)=>
      admin.send('PATCH',taskUrl(item),{version:item.version,dependencies:[index?a.id:b.id]})));
    assert.deepEqual(writes.map(r=>r.statusCode).sort(),[200,409]);
    const [first,last]=writes[0].statusCode===200?[a,b]:[b,a];
    await admin('PATCH',taskUrl(c),{version:c.version,dependencies:[first.id]});
    await admin('PATCH',taskUrl(last),{version:last.version,title:'不应写入',dependencies:[c.id]},409);
    assert.equal((await admin('GET',taskUrl(last))).title,last.title);
    await admin('POST',taskUrl(last)+'/archive',{version:last.version},409);
    const archived=await admin('POST',taskUrl(c)+'/archive',{version:2});
    assert.equal(archived.archived,true);
    await admin('GET',taskUrl(c),undefined,404);
  });

  await t.test('仅本人可见时排除无权访问的依赖，普通编辑保留原有隐藏关系',async()=>{
    await admin('POST','/roles',{code:'individual',name:'仅本人',dataScope:'self',menus:['tasks'],actions:['project:view','task:view','task:edit']});
    await admin('POST','/accounts',{username:'individual',memberId:outsider.id,password,roleCode:'individual'});
    await admin('POST',path+'/members',{memberId:outsider.id});
    const self=await login('individual');
    const mine=await create('仅我可见的任务',{assigneeId:self.id,dependencies:[parent.id]});
    assert.equal((await self('GET','/tasks')).length,1);
    await self('GET',taskUrl(parent),undefined,404);
    assert.deepEqual((await self('GET',taskUrl(mine))).dependencies,[]);
    await self('PATCH',taskUrl(mine),{version:1,description:'我的进度',dependencies:[]});
    assert.deepEqual((await admin('GET',taskUrl(mine))).dependencies,[parent.id]);
    await admin('PATCH','/roles/individual',{actions:['project:view','task:view']});
    await self('POST',taskUrl(mine)+'/discussions',{content:'只读账号不得写入'},403);
  });

  await t.test('归档后所有相关记录对普通页面不可见，数据库仍保留记录',async()=>{
    await admin('POST',path+'/archive',{version:1},409);
    await admin('POST',path+'/archive',{version:2});
    await admin('GET',path,undefined,404);
    await admin('GET',taskUrl(leaf),undefined,404);
    await admin('GET',path+'/members',undefined,404);
    assert.deepEqual(await employee('GET','/tasks'),[]);
    assert.equal((await admin('GET','/tasks')).length,1);
    assert.ok((await pg.pool.query('SELECT 1 FROM tasks WHERE project_id=$1',[project.id])).rowCount>=3);
  });
});
