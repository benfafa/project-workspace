import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {demo} from './demo.mjs';

test('项目仓库、签名、重复投递、开发记录和并发领取',async t=>{
  const env=await demo();
  t.after(env.close);
  async function login(username){
    const r=await fetch(env.url+'/api/v1/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username,password:env.password})});
    const headers={cookie:r.headers.get('set-cookie').split(';')[0],'x-csrf-token':(await r.json()).data.csrfToken,'content-type':'application/json'};
    return async(path,method='GET',body,status=200)=>{
      const response=await fetch(env.url+'/api/v1'+path,{method,headers,body:JSON.stringify(body)});
      const result=await response.json();
      assert.equal(response.status,status,path+' '+result.message);
      return result.data;
    };
  }
  const admin=await login('demo'),member=await login('partner');
  const projectId=(await member('/projects')).find(p=>p.name.includes('星港')).id;
  const base='/projects/'+projectId+'/github';
  const repository='example/service';
  await member(base,'POST',{repository},403);
  const {id,secret}=await admin(base,'POST',{repository});
  assert.equal((await admin(base))[0].secret,undefined);
  const task=await admin('/tasks','POST',{projectId,title:'接入测试',assigneeId:null});
  const other=(await admin('/projects')).find(p=>p.id!==projectId);
  const outside=await admin('/tasks','POST',{projectId:other.id,title:'另一个项目'});
  const path='/tasks/'+task.id;
  const hook=async(event,fields,status=200,key=secret)=>{
    const body=JSON.stringify({repository:{full_name:repository},sender:{login:'tester'},...fields},null,2);
    const signature='sha256='+createHmac('sha256',key).update(body).digest('hex');
    const res=await fetch(env.url+'/hooks/github/'+id,{method:'POST',headers:{'content-type':'application/json','x-github-event':event,'x-hub-signature-256':signature},body});
    const result=await res.json();
    assert.equal(res.status,status,event+' '+result.message);
    return result.data;
  };
  await hook('ping',{},401,'invalid');
  await hook('ping',{repository:{full_name:'other/name'}},403);
  await hook('ping',{});
  const title='修复 PW-'+task.id+' PW-'+outside.id;
  const push={commits:[{id:'a'.repeat(40),message:title,author:{username:'alice'}}]};
  assert.equal((await hook('push',push)).linked,1);
  assert.equal((await hook('push',push)).duplicate,true);
  await hook('pull_request',{action:'opened',pull_request:{title,number:7}});
  await hook('pull_request_review',{review:{state:'approved'},pull_request:{title:'评审',number:7}});
  await hook('pull_request',{action:'closed',pull_request:{title:'改名',number:7,merged:true}});
  await hook('issues',{action:'opened',issue:{number:8,title}});
  const {events}=await member(path+'/development');
  assert.deepEqual(events.map(e=>e.state),['opened','merged','approved','opened','pushed']);
  assert.equal((await admin('/tasks/'+outside.id+'/development')).events.length,0);
  const claim=()=>member(path+'/claim','POST',{version:task.version});
  const results=await Promise.allSettled([claim(),claim()]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  await member(path+'/claim','POST',{version:task.version},409);
  const current=await member(path);
  assert.equal(current.status,'in_progress');
  assert.equal(current.assigneeId,(await member('/me')).user.memberId);
  const date=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  const summary=await member('/projects/'+projectId+'/work-summary?from='+date);
  assert.equal(summary.items.find(i=>i.id===task.id).linkedEvents,5);
  await admin(base+'/'+id,'DELETE',{});
  await hook('ping',{},404);
  assert.equal((await member(path+'/development')).events.length,5);
});
