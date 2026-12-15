import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';

test('测试计划、执行与缺陷复测',async t=>{
  const pg=await cluster();
  let app;
  t.after(async()=>{await app?.close();await pg.close();});
  await migrate(pg.pool);
  const password=randomBytes(18).toString('hex');
  await createAdmin(pg.pool,'operator',password,'管理员');
  app=await createApp(pg.pool);
  async function login(username){
    const res=await app.inject({method:'POST',url:'/api/v1/auth/login',payload:{username,password}});
    const headers={cookie:res.headers['set-cookie'].split(';')[0],'x-csrf-token':res.json().data.csrfToken};
    return async(path,payload,expected=200)=>{
      const resp=await app.inject({method:payload?'POST':'GET',url:'/api/v1'+path,payload,headers});
      assert.ok([expected].flat().includes(resp.statusCode),path+' '+resp.json().message);
      return resp.json().data;
    };
  }
  const admin=await login('operator');
  const add=(username,roleCode)=>admin('/team/members',{name:username,username,password,roleCode});
  await add('leader','pm');
  const dev=await add('tester','member'),other=await add('outside','member');
  const pm=await login('leader'),user=await login('tester'),out=await login('outside');
  const p=await pm('/projects',{name:'交付验收',memberIds:[dev.id]});
  const url='/testing/'+p.id;
  await out(url,undefined,404);
  await user(url+'/plans',{title:'未授权'},403);
  const {id:planId}=await pm(url+'/plans',{title:'登录回归'});
  await pm(url+'/close',{planId},409);
  const {id:caseId}=await pm(url+'/cases',{planId,title:'登录',steps:'输入账号',expected:'出现工作台'});
  const run={planId,caseId,version:1,passed:false,note:'页面空白',assigneeId:dev.id};
  await user(url+'/run',{...run,assigneeId:other.id},400);
  const {defectId}=await pm(url+'/run',run);
  await user(url+'/run',run,409);
  await pm(url+'/close',{planId},409);
  const ref={caseId,planId,defectId,version:1,note:'已修复'};
  await pm(url+'/fix',ref,403);
  await user(url+'/fix',ref);
  await pm(url+'/retest',{...ref,version:2,passed:false,note:'仍未显示'},200);
  await user(url+'/fix',{...ref,version:3});
  const final={...ref,version:4,passed:true,note:'已显示工作台'};
  const results=await Promise.allSettled([pm(url+'/retest',final,[200,404]),pm(url+'/retest',final,[200,404])]);
  for(const r of results)if(r.status==='rejected')throw r.reason;
  await pm(url+'/close',{planId});
  await user(url+'/run',{...run,version:4},409);
  const view=await user(url);
  assert.equal(view.runs.length,3);
  assert.equal(view.changes.length,5);
  assert.equal(view.plans[0].closed,true);
  assert.equal(view.runs.find(r=>r.defectId).status,'closed');
});
