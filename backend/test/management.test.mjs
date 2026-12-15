import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,randomUUID} from 'node:crypto';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';

test('经营管理 · 工时计价、项目组合、资源冲突与模板',async t=>{
  const pg=await cluster();
  let app;
  t.after(async()=>{try{await app?.close();}finally{await pg.close();}});
  await migrate(pg.pool);
  const password=randomBytes(18).toString('hex');
  await createAdmin(pg.pool,'owner',password,'管理员');
  app=await createApp(pg.pool);
  async function login(username){
    const session=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username,password}});
    assert.equal(session.statusCode,200);
    const {csrfToken,user}=session.json().data;
    const headers={cookie:session.headers['set-cookie'].split(';')[0],'x-csrf-token':csrfToken};
    const request=async(path,payload,expected=200,method=payload?'POST':'GET')=>{
      const res=await app.inject({method,url:'/api/v1'+path,payload,headers});
      const {data,message}=res.json();
      assert.equal(res.statusCode,expected,method+' '+path+' '+message);
      return data;
    };
    return Object.assign(request,{id:user.memberId});
  }
  const admin=await login('owner');
  const add=(username,roleCode)=>admin('/team/members',{name:username,username,roleCode,password});
  await add('planner','pm');await add('worker','member');
  const pm=await login('planner'),member=await login('worker');
  const project=await admin('/projects',{name:'费用核算',budget:0.1,memberIds:[pm.id,member.id]});
  const second=await admin('/projects',{name:'另一个项目',budget:0.02});
  const task=await admin('/tasks',{title:'实施',assigneeId:member.id,projectId:project.id,
    startDate:'2028-02-28',endDate:'2028-03-01',estimatedHours:15});
  const costs='/management/costs/'+project.id;
  const portfolios='/management/portfolios';
  const templates='/management/templates';
  const reports='/management/reports';
  const req=extra=>({...extra,requestId:randomUUID()});

  await t.test('查看与导出都按当前角色及可见项目范围限制',async()=>{
    await member(reports,undefined,403);
    await member('/management/resources?from=2028-02-29&to=2028-02-29',undefined,403);
    await pm(costs,undefined,403);
    await pm(reports+'?projectId='+second.id,undefined,404);
    assert.equal((await pm(reports+'?export=1')).summary.projects,1);
    assert.equal((await admin(costs)).summary.budget,'1000.00');
    await pg.pool.query("DELETE FROM role_permissions WHERE role_code='pm' AND permission_key='management:export'");
    await pm(reports+'?export=1',undefined,403);
    await pm(reports);
  });

  await t.test('费用重试不重复入账，同一凭证、陈旧修改和作废后修改均被拒绝',async()=>{
    const input=req({description:'差旅车票',category:'travel',amount:'30.25',voucher:'X-1',spentOn:'2028-02-29'});
    const url=costs+'/expenses';
    await pm(url,input,403);
    const [a,b]=await Promise.all([admin(url,input),admin(url,input)]);
    assert.equal(a.id,b.id);
    await admin(url,{...input,amount:'31.25'},409);
    await admin(url,req(input),409);
    await admin(url,req({...input,voucher:'',amount:'0.099'}),400);
    const item=url+'/'+a.id;
    await admin(item,{amount:'42.58',version:1},200,'PATCH');
    await admin(item,{amount:'1',version:1},409,'PATCH');
    assert.equal((await admin(costs)).summary.balance,'957.42');
    await admin(item+'/void',{reason:'重复报销',version:2});
    await admin(item,{amount:'1',version:3},409,'PATCH');
    const ledger=await admin(costs);
    assert.equal(ledger.expenses[0].voidReason,'重复报销');
    assert.equal(ledger.summary.expenses,'0.00');
    await admin(url,req(input));
  });

  await t.test('只有审批通过才计入人工，核对生效日期、成员覆盖和分位四舍五入',async()=>{
    const submit=async(workDate,hours)=>{
      const entry=await member('/timesheet',{taskId:task.id,workDate,hours});
      return member('/timesheet/'+entry.id+'/submit',{approverId:admin.id,version:entry.version});
    };
    const approve=e=>admin('/approvals/'+e.approvalId+'/approve',{});
    const first=await submit('2028-02-28',1.25);
    assert.equal((await admin(costs)).labor.length,0);
    await approve(first);
    assert.equal((await admin(costs)).summary.unpriced,1);
    const rate=await admin(costs+'/rates',req({hourlyRate:'50.00',effectiveOn:'2028-02-01'}));
    await admin(costs+'/rates',req({hourlyRate:'62.00',effectiveOn:'2028-02-29'}));
    await admin(costs+'/rates',req({memberId:member.id,hourlyRate:'60.01',effectiveOn:'2028-02-29'}));
    await approve(await submit('2028-02-29',1.5));
    const rejected=await submit('2028-02-29',4);
    await admin('/approvals/'+rejected.approvalId+'/reject',{comment:'无效'});
    await admin(costs+'/rates/'+rate.id,{hourlyRate:'48.00',version:1},200,'PATCH');
    const {summary:s,labor}=await admin(costs+'?export=1');
    assert.equal(s.unpriced,0);
    assert.equal(s.approvedMinutes,165);
    assert.deepEqual(labor.map(r=>r.amount),['90.02','60.00']);
    assert.equal(s.labor,'150.02');
    assert.equal(s.total,'180.27');
    assert.equal(s.balance,'819.73');
    assert.equal((await admin(reports)).summary.approvedMinutes,165);
  });

  await t.test('排期按完整日期跨度分摊，跨月闰日重叠并超载，限制查询窗口',async()=>{
    const day='/management/resources?from=2028-02-29&to=2028-02-29';
    await admin('/tasks',{title:'验收',assigneeId:member.id,projectId:project.id,
      startDate:'2028-02-29',endDate:'2028-02-29',estimatedHours:4});
    const {cells}=await pm(day);
    assert.equal(cells.length,1);
    assert.equal(cells[0].minutes,540);
    assert.equal(cells[0].overlap,true);
    assert.equal(cells[0].overloaded,true);
    assert.equal((await pm(day+'&capacity=10')).cells[0].overloaded,false);
    await pm(day+'&projectId='+second.id,undefined,404);
    await pm('/management/resources?from=2028-02-29&to=2028-05-29',undefined,400);
  });

  await t.test('组合聚合可见项目，撤销成员后重算，非成本角色响应中无金额',async()=>{
    await pm(portfolios,req({name:'越权',projectIds:[second.id]}),404);
    await admin(portfolios,req({name:'管理组合',projectIds:[project.id,second.id]}));
    const {id}=await pm(portfolios,req({name:'规划',projectIds:[project.id]}));
    const [portfolio]=await pm(portfolios);
    assert.equal(portfolio.costs,undefined);
    assert.equal(portfolio.summary.projects,1);
    assert.equal(portfolio.summary.tasks,2);
    const [all]=await admin(portfolios);
    assert.equal(all.costs.budget,'1200.00');
    assert.equal(all.costs.balance,'1019.73');
    await admin(portfolios+'/'+id+'/archive',{version:1},404);
    await admin('/projects/'+project.id+'/members/'+pm.id,undefined,200,'DELETE');
    const [changed]=await pm(portfolios);
    assert.equal(changed.summary.tasks,0);
    assert.deepEqual(changed.projectIds,[]);
    assert.deepEqual(changed.projects,[]);
    await pm(portfolios+'/'+id+'/archive',{version:1});
    assert.deepEqual(await pm(portfolios),[]);
  });

  await t.test('模板生成真实三级任务，失败回滚且并发重试仅产生一个项目',async()=>{
    const definition=req({name:'交付清单',items:[
      {title:'准备',duration:5},{title:'评审',depth:2,startDay:2},{title:'签字',depth:3,startDay:3}
    ]});
    await pm(templates,req({...definition,items:[{title:'无上级',depth:2}]}),400);
    const {id}=await pm(templates,definition);
    const url=templates+'/'+id+'/instantiate';
    const input=req({name:'启动',startDate:'2028-02-28',version:1});
    await admin(url,input,404);
    await pm(url,req({...input,taskFields:{unknown:'应当回滚'}}),400);
    assert.deepEqual(await pm('/projects'),[]);
    const [first,second]=await Promise.all([pm(url,input),pm(url,input)]);
    assert.equal(first.projectId,second.projectId);
    await pm(url,{...input,name:'不允许复用请求标识'},409);
    const created=await pm('/projects');
    assert.equal(created.length,1);
    assert.equal(created[0].endDate,'2028-03-03');
    const rows=await pm('/tasks?projectId='+first.projectId);
    assert.equal(rows.length,3);
    const leaf=rows.find(i=>i.level==='minitask');
    assert.equal(leaf.title,'签字');
    assert.equal(leaf.startDate,'2028-03-01');
    assert.equal(leaf.parentId,rows.find(r=>r.level==='subtask').id);
    await pm(templates+'/'+id,{...definition,version:1,name:'新版本'},200,'PUT');
    await pm(url,req(input),409);
    await pm(templates+'/'+id+'/archive',{version:2});
    assert.deepEqual(await pm(templates),[]);
    assert.equal((await pm('/projects')).length,1);
  });
});
