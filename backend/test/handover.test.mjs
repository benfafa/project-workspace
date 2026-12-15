import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';

test('离职交接 · 测试计划、缺陷、投标与检查项',async t=>{
  const db=await cluster();
  let app;
  t.after(async()=>{try{await app?.close();}finally{await db.close();}});
  await migrate(db.pool);
  const password=randomBytes(18).toString('hex');
  await createAdmin(db.pool,'operator',password,'管理员');
  app=await createApp(db.pool);
  async function login(username){
    const auth=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username,password}});
    assert.equal(auth.statusCode,200);
    const {csrfToken,user}=auth.json().data;
    const headers={cookie:auth.headers['set-cookie'].split(';')[0],'x-csrf-token':csrfToken};
    const api=async(path,payload,status=200,method=payload?'POST':'GET')=>{
      const res=await app.inject({method,url:'/api/v1'+path,payload,headers});
      const body=res.json();
      assert.equal(res.statusCode,status,method+' '+path+' '+body.message);
      return body.data;
    };
    return Object.assign(api,{id:user.memberId});
  }
  const admin=await login('operator');
  for(const username of ['outgoing','incoming'])await admin('/team/members',{name:username,username,password,roleCode:'pm'});
  const person=await login('outgoing'),next=await login('incoming');
  const base='/team/members/'+person.id;
  const preview=base+'/offboarding-preview',offboard=base+'/offboard';
  const handover={successorId:next.id};
  const createProject=async name=>(await admin('/projects',{name,memberIds:[person.id]})).id;
  const planProject=await createProject('计划'),bugProject=await createProject('缺陷');
  const bidProject=await createProject('标书'),itemProject=await createProject('检查项');
  const history=await createProject('已办');
  const remove=id=>'/projects/'+id+'/members/'+person.id;
  const one=async(sql,...args)=>(await db.pool.query(sql,args)).rows[0];

  // Create independent obligations so a missed join cannot be hidden by a project manager role.
  await admin('/projects/'+planProject,{managerId:person.id,version:1},200,'PATCH');
  const plan=(await person('/testing/'+planProject+'/plans',{title:'计划'})).id;
  await admin('/projects/'+planProject,{managerId:admin.id,version:2},200,'PATCH');
  const qa='/testing/'+bugProject;
  const {id:planId}=await admin(qa+'/plans',{title:'缺陷回归'});
  const {id:caseId}=await admin(qa+'/cases',{planId,title:'登录',steps:'输入账号',expected:'成功'});
  const {defectId}=await admin(qa+'/run',{planId,caseId,assigneeId:person.id,version:1,passed:false,note:'无法进入'});
  const tender=async(projectId,ownerId)=>admin('/tenders',{projectId,title:'报价',endDate:'2030-05-01',ownerId});
  const own=await tender(bidProject,person.id);
  const itemOnly=await tender(itemProject,admin.id);
  const work=(t,version,status='todo')=>admin('/tenders/'+t.id+'/tasks',{version,title:'核对资质',kind:'check',assigneeId:person.id,status});
  await work(own,1);
  const done=await work(own,2,'done');
  const item=await work(itemOnly,1,'progress');
  const closed=await tender(history,person.id);
  const closedWork=await work(closed,1);
  await admin('/tenders/'+closed.id,{version:2,status:'void'},200,'PATCH');
  const archived=await tender(history,person.id);
  await admin('/tenders/'+archived.id+'/archive',{version:1});
  const closedPlan=await one('INSERT INTO qa_plans(project_id,title,owner_id,closed) VALUES($1,$2,$3,true) RETURNING id',history,'已结束',person.id);

  await t.test('移除成员逐项阻止，已归档、定案和已关闭工作不再阻止',async()=>{
    for(const projectId of [planProject,bugProject,bidProject,itemProject]){
      await admin(remove(projectId),undefined,409,'DELETE');
    }
    await admin(remove(history),undefined,200,'DELETE');
    await person(remove(itemProject),undefined,403,'DELETE');
    await next(preview,undefined,403);
    await next(offboard,handover,403);
    assert.deepEqual(await admin(preview),{tasks:0,projects:0,affairs:0,milestones:0,qaPlans:1,qaDefects:1,tenders:1,tenderTasks:2});
    await admin(offboard,{},409);
    await admin(offboard,{successorId:person.id},409);
    assert.deepEqual(await next('/projects'),[]);
  });

  await t.test('并发项目写入导致交接冲突，重试前离职人与接任人均未被修改',async()=>{
    const writer=await db.pool.connect();
    try{
      await writer.query('BEGIN');
      await writer.query('SELECT id FROM projects WHERE id=$1 FOR UPDATE',[itemProject]);
      await admin(offboard,handover,409);
    }finally{await writer.query('ROLLBACK');writer.release();}
    assert.equal((await person('/me')).user.memberId,person.id);
    assert.equal((await admin('/tenders/'+own.id)).ownerId,person.id);
    assert.deepEqual(await next('/projects'),[]);
  });

  await t.test('交接补齐项目成员、撤销旧账号、作废旧版本并允许接任人继续处理',async()=>{
    const counts=await admin(offboard,handover);
    assert.equal(counts.qaDefects,1);
    await person('/me',undefined,401);
    await admin(offboard,handover,409);
    assert.deepEqual((await next('/projects')).map(p=>p.id).sort(),[planProject,bugProject,bidProject,itemProject].sort());
    assert.equal((await one('SELECT owner_id FROM qa_plans WHERE id=$1',plan)).owner_id,next.id);
    const QA=await next(qa);
    assert.equal(QA.runs[0].assigneeId,next.id);
    assert.ok(QA.changes.some(change=>change.action==='离职移交'&&change.note==='outgoing → incoming'));
    const fix={planId,caseId,defectId,note:'已恢复'};
    await next(qa+'/fix',{...fix,version:1},409);
    await next(qa+'/fix',{...fix,version:2});
    const tender=await next('/tenders/'+own.id);
    assert.equal(tender.ownerId,next.id);
    assert.equal(tender.version,4);
    assert.equal(tender.tasks.find(x=>x.id!==done.id).assigneeId,next.id);
    assert.equal(tender.tasks.find(x=>x.id===done.id).assigneeId,person.id);
    const updated=await next('/tenders/'+itemOnly.id);
    assert.equal(updated.version,3);
    assert.equal(updated.ownerId,admin.id);
    assert.equal(updated.tasks[0].assigneeId,next.id);
    const taskUrl='/tenders/'+itemOnly.id+'/tasks/'+item.id;
    await next(taskUrl,{version:2,status:'done'},409,'PATCH');
    await next(taskUrl,{version:3,status:'done'},200,'PATCH');
  });

  await t.test('保留历史计划、投标、任务和操作审计',async()=>{
    assert.equal((await one('SELECT owner_id FROM qa_plans WHERE id=$1',closedPlan.id)).owner_id,person.id);
    for(const row of [closed,archived]){
      assert.equal((await one('SELECT owner_id FROM tenders WHERE id=$1',row.id)).owner_id,person.id);
    }
    assert.equal((await one('SELECT assignee_id FROM tender_tasks WHERE id=$1',closedWork.id)).assignee_id,person.id);
    const log=await one("SELECT detail FROM audit_events WHERE action='member.offboard' AND target=$1",person.id);
    assert.equal(log.detail.successor,next.id);
    assert.equal(log.detail.tenderTasks,2);
  });
});
