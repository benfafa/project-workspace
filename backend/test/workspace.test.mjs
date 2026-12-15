import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomBytes} from 'node:crypto';
import {createApp} from '../dist/app.js';
import {migrate,assertMigrated} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {cluster} from './cluster.mjs';
const run=promisify(execFile);

test('隔离环境 · 新建到恢复',async t=>{
  const c=await cluster();
  const {pool,env}=c;
  let app;
  t.after(async()=>{try{await app?.close();}finally{await c.close();}});
  const pwd=randomBytes(18).toString('hex');
  await t.test('迁移、重复执行和并发初始化',async()=>{
    assert.ok((await migrate(pool)).length>=3);
    assert.deepEqual(await migrate(pool),[]);
    await assertMigrated(pool);
    for(const name of ['members','accounts','projects','tasks','affairs','time_entries','departments','sessions']) {
      assert.equal((await pool.query('SELECT count(*)::int n FROM '+name)).rows[0].n,0);
    }
    const setup=await Promise.allSettled([1,2].map(()=>createAdmin(pool,'operator',pwd,'维护员')));
    assert.equal(setup.filter(s=>s.status==='fulfilled').length,1);
    assert.equal(setup.find(s=>s.status==='rejected').reason.statusCode,409);
  });
  app=await createApp(pool);
  function client(){
    let cookie='',csrf='';
    return async (method,path,payload,expected=200)=>{
      const res=await app.inject({url:'/api/v1'+path,method,headers:{cookie,'x-csrf-token':csrf},payload});
      const body=res.json();
      assert.equal(res.statusCode,expected,method+' '+path+' '+res.statusCode+' '+body.message);
      assert.equal(body.code,expected);
      if(res.headers['set-cookie'])cookie=res.headers['set-cookie'].split(';')[0];
      if(body.data?.csrfToken)csrf=body.data.csrfToken;
      return body.data;
    };
  }
  const admin=client(),pm=client(),user=client(),stranger=client();
  const signIn=(request,username)=>request('POST','/auth/login',{username,password:pwd});
  let leader,member,outsider,project,task,affair;
  await t.test('无旧服务入口，未登录不能到达业务接口，管理员看到空项目',async()=>{
    for(const path of ['/proxy/__meta','/proxy/api/projects','/api/local/config','/data/users.json','/.git/config','/server.mjs','/backend/package.json']){
      const res=await app.inject({url:path});assert.equal(res.statusCode,404,path);
    }
    await user('GET','/projects',undefined,401);
    const denied=await app.inject({url:'/api/v1/auth/login',method:'POST',headers:{origin:'https://different.invalid'},payload:{username:'operator',password:pwd}});
    assert.equal(denied.statusCode,403);
    const me=await signIn(admin,'operator');
    assert.equal(me.user.roleCode,'admin');
    assert.deepEqual(await admin('GET','/projects'),[]);
    assert.deepEqual(await admin('GET','/tasks/board'),{todo:[],progress:[],review:[],done:[]});
    assert.equal((await admin('GET','/reports/dashboard')).totalProjects,0);
    assert.equal((await admin('GET','/search?q=a')).total,0);
  });
  await t.test('从界面同款 API 建组织、账号、项目和任务',async()=>{
    const dep=await admin('POST','/departments',{name:'交付一部'});
    const make=(name,username,roleCode)=>admin('POST','/team/members',{name,username,roleCode,password:pwd,departmentId:dep.id});
    leader=await make('项目负责人','leader','pm');
    member=await make('开发成员','worker','member');
    outsider=await make('外部成员','outsider','member');
    await signIn(pm,'leader');await signIn(user,'worker');await signIn(stranger,'outsider');
    project=await pm('POST','/projects',{name:'红杉计划',memberIds:[member.id]});
    assert.equal(project.managerId,leader.id);
    assert.equal((await user('GET','/projects')).length,1);
    task=await pm('POST','/tasks',{projectId:project.id,title:'跨月验收',assigneeId:member.id,startDate:'2028-02-28',endDate:'2028-03-02'});
    assert.equal(task.assigneeId,member.id);
    assert.equal((await user('GET','/tasks/board')).todo.length,1);
  });
  await t.test('项目隔离覆盖详情、写入、搜索、排期与总览',async()=>{
    await stranger('GET','/tasks/'+task.id,undefined,404);
    await stranger('PATCH','/tasks/'+task.id,{title:'无效操作',version:1},404);
    assert.deepEqual(await stranger('GET','/projects'),[]);
    assert.equal((await stranger('GET','/search?q='+encodeURIComponent('跨月'))).total,0);
    assert.equal((await stranger('GET','/reports/dashboard')).totalTasks,0);
    assert.deepEqual((await stranger('GET','/reports/dashboard')).delivery,[]);
    assert.deepEqual((await stranger('GET','/team-schedule?from=2028-02-29&to=2028-03-01')).groups,[]);
    assert.equal((await user('GET','/search?q='+encodeURIComponent('跨月'))).results[0].id,task.id);
  });
  await t.test('收藏及访问按账号隔离，项目动态和趋势遵循可见范围',async()=>{
    const path='/projects/'+project.id;
    await stranger('GET',path+'/insights',undefined,404);
    await stranger('PUT',path+'/visit',{},404);
    await stranger('PUT',path+'/favorite',{favorite:true},404);
    await user('PUT',path+'/favorite',{favorite:'yes'},400);
    await user('PUT',path+'/favorite',{favorite:true});
    await user('PUT',path+'/visit',{});
    const mine=await user('GET',path);
    assert.ok(mine.favorite&&mine.visitedAt);
    assert.equal((await pm('GET',path)).favorite,false);
    assert.equal((await pm('GET',path)).visitedAt,null);
    await user('PUT',path+'/favorite',{favorite:false});
    assert.equal((await user('GET',path)).visitedAt,mine.visitedAt);
    const data=await user('GET',path+'/insights');
    assert.ok(data.events.some(e=>e.action==='task.create'&&e.title===task.title));
    assert.ok(data.events.some(e=>e.action==='project.create'));
    assert.ok(!data.events.some(e=>'detail' in e));
    assert.equal(data.trend.length,14);
    assert.equal(data.trend.at(-1).added,1);
  });
  await t.test('讨论回复、关注、提及去重与消息本人隔离',async()=>{
    const path='/tasks/'+task.id;
    await stranger('PUT',path+'/watch',{watching:true},404);
    await user('PUT',path+'/watch',{watching:true});
    assert.equal((await user('GET',path)).watching,true);
    await pm('POST',path+'/discussions',{content:'错误提醒',mentions:[outsider.id]},400);
    const comment=await pm('POST',path+'/discussions',{content:'请复测',mentions:[member.id]});
    const inbox=await user('GET','/notifications?category=task');
    assert.equal(inbox.byCategory.task,1);
    assert.equal(inbox.items[0].route,'#/task-detail/'+task.id);
    const ids=inbox.items.map(i=>i.id);
    assert.equal((await stranger('PUT','/notifications/read-selected',{ids})).updated,0);
    assert.equal((await user('PUT','/notifications/read-selected',{ids})).updated,1);
    await user('POST',path+'/discussions',{replyTo:comment.id,content:'已完成复测'});
    const row=(await pm('GET',path)).discussions;
    assert.equal(row.length,2);
    assert.equal(row[1].replyTo,comment.id);
    assert.equal((await pm('GET','/notifications?category=task')).byCategory.task,1);
    await user('PUT',path+'/watch',{watching:false});
    await pm('POST',path+'/discussions',{content:'关闭提醒后'});
    assert.equal((await user('GET','/notifications?category=task&unread=1')).items.length,0);
  });
  await t.test('工作台按账号保存，动态筛选与翻页',async()=>{
    const layout={columns:1,widgets:['personal'],shortcuts:['tasks']};
    await user('PUT','/me/dashboard',layout);
    await user('PUT','/me/dashboard',{...layout,shortcuts:['unknown']},400);
    assert.deepEqual((await user('GET','/reports/dashboard')).layout,layout);
    assert.equal((await pm('GET','/reports/dashboard')).layout,null);
    const path='/projects/'+project.id+'/insights?kind=discussion';
    await user('GET',path+'&from=2026-12-20&to=2026-12-10',undefined,400);
    assert.equal((await pm('GET',path+'&actor='+member.id)).events.length,1);
    assert.equal((await pm('GET',path+'&to=2000-01-01')).events.length,0);
    await pool.query("INSERT INTO task_events(task_id,actor_id,action) SELECT $1,$2,'task.comment' FROM generate_series(1,31)",[task.id,member.id]);
    const first=await pm('GET',path),last=await pm('GET',path+'&page=2');
    assert.equal(first.events.length,30);
    assert.ok(first.hasMore);
    assert.equal(last.events.length,4);
    assert.equal(last.hasMore,false);
  });
  await t.test('改期与并发冲突，按周交集选取闰日',async()=>{
    const getPeriod=()=>user('GET','/team-schedule?from=2028-02-29&to=2028-02-29&groupBy=project');
    assert.equal((await getPeriod()).groups[0].tasks[0].id,task.id);
    await user('GET','/team-schedule?from=2027-02-29&to=2027-03-01',undefined,400);
    const changed=await user('PUT','/tasks/'+task.id+'/status',{status:'in_progress',version:task.version});
    await pm('PATCH','/tasks/'+task.id,{version:task.version,startDate:'2028-03-01'},409);
    task=await pm('PATCH','/tasks/'+task.id,{version:changed.version,startDate:'2028-03-01'});
    assert.equal(task.status,'in_progress');
    assert.equal(task.assigneeId,member.id);
    assert.equal((await getPeriod()).groups.length,0);
    assert.equal((await user('GET','/tasks/board')).progress[0].startDate,'2028-03-01');
  });
  await t.test('事务负责人、工时及越权限制',async()=>{
    affair=await user('POST','/affairs',{title:'差旅复核',startDate:'2028-03-01',participants:[{memberId:leader.id}]});
    assert.equal(affair.assigneeId,member.id);
    await user('POST','/affairs/'+affair.id+'/hours',{hours:1.25,date:'2028-03-01'});
    await user('POST','/affairs/'+affair.id+'/hours',{hours:-1},400);
    await stranger('POST','/affairs/'+affair.id+'/hours',{hours:2},404);
    assert.equal((await stranger('GET','/affairs?scope=all')).length,0);
    assert.equal((await user('GET','/affairs'))[0].actualHours,1.25);
    await pm('POST','/affairs/'+affair.id+'/convert',{projectId:project.id},403);
  });
  await t.test('事务转换失败回滚，重复提交只生成一条任务和一份工时',async()=>{
    const path='/affairs/'+affair.id+'/convert';
    const input={projectId:project.id,taskId:task.id,version:affair.version};
    await pool.query(`CREATE FUNCTION trip() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'rollback for test'; END $$;
      CREATE TRIGGER abort_conversion BEFORE UPDATE OF converted_task_id ON affairs FOR EACH ROW EXECUTE FUNCTION trip()`);
    try{await user('POST',path,input,500);}
    finally{await pool.query('DROP TRIGGER abort_conversion ON affairs; DROP FUNCTION trip()');}
    assert.equal((await user('GET','/tasks')).length,1);
    assert.equal((await user('GET','/affairs'))[0].actualHours,1.25);
    const [a,b]=await Promise.all([user('POST',path,input),user('POST',path,input)]);
    assert.equal(a.id,b.id);assert.equal(a.parentId,task.id);
    assert.deepEqual(a.participantIds,[leader.id]);assert.equal(a.actualHours,1.25);
    await user('POST',path,{projectId:project.id},409);
    assert.equal((await user('GET','/reports/dashboard')).totalTasks,2);
    assert.equal((await user('GET','/reports/dashboard')).delivery[0].total,2);
    const entries=(await pool.query('SELECT * FROM time_entries')).rows;
    assert.equal(entries.length,1);assert.equal(entries[0].source_affair_id,affair.id);
    assert.equal(entries[0].task_id,a.id);assert.equal(entries[0].affair_id,null);
    const list=(await user('GET','/team-schedule?from=2028-03-01&to=2028-03-01')).groups.flatMap(r=>r.tasks);
    assert.equal(list.length,2);assert.ok(list.every(x=>x.level!=='affair'));
  });
  await t.test('增加项目成员并撤销其查看权限，已登录会话立即生效',async()=>{
    await pm('POST','/projects/'+project.id+'/members',{memberId:outsider.id});
    assert.equal((await stranger('GET','/tasks')).length,2);
    await pm('DELETE','/projects/'+project.id+'/members/'+outsider.id);
    assert.equal((await stranger('GET','/tasks')).length,0);
    await stranger('GET','/tasks/'+task.id,undefined,404);
  });
  await t.test('应用重启，数据库离线与恢复',async()=>{
    await app.close();app=await createApp(pool);
    assert.equal((await user('GET','/tasks')).length,2);
    await c.stop();
    assert.equal((await app.inject({url:'/healthz'})).statusCode,200);
    assert.equal((await app.inject({url:'/readyz'})).statusCode,503);
    await user('GET','/tasks',undefined,503);
    await c.start();
    assert.equal((await app.inject({url:'/readyz'})).statusCode,200);
    assert.equal((await user('GET','/tasks')).length,2);
  });
  await t.test('备份后恢复到另一个全新数据库并读写',async()=>{
    const file=c.dir+'/archive.dump';
    await run('pg_dump',['--format=custom','-f',file,'postgres'],{env});
    await run('createdb',['restored'],{env});
    await run('pg_restore',['--exit-on-error','--no-owner','-d','restored',file],{env});
    const {Pool}=await import('pg');
    const restored=new Pool({host:c.dir,port:5432,user:env.PGUSER,database:'restored'});
    const restoredApp=await createApp(restored);
    try{
      await assertMigrated(restored);
      await restored.query('DELETE FROM sessions');
      const original=app;app=restoredApp;
      try{
        const request=client();await signIn(request,'worker');
        assert.equal((await request('GET','/tasks')).length,2);
        assert.equal((await request('GET','/tasks/board')).progress[0].id,task.id);
        await request('POST','/affairs',{title:'恢复后写入',startDate:'2028-03-02'});
        assert.equal((await request('GET','/affairs')).length,2);
      }finally{app=original;}
    }finally{await restoredApp.close();await restored.end();}
    assert.equal((await user('GET','/affairs')).length,1);
  });
});
