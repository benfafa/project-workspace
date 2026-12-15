import {observeConnections} from './outbound.mjs';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {chromium} from 'playwright-core';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';

delete process.env.APP_ORIGIN;
process.env.COOKIE_SECURE='0';
const pg=await cluster();
const password=randomBytes(16).toString('hex');
const problems=[],pages=[];
const finishNetworkCheck=observeConnections(problems,pg.dir,()=>app?.server.address());
let app,browser;
try {
  await migrate(pg.pool);
  await createAdmin(pg.pool,'operator',password,'管理员');
  app=await createApp(pg.pool);
  const base=await app.listen({host:'127.0.0.1',port:0});
  const executablePath=process.env.CHROME_PATH||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'/usr/bin/chromium');
  browser=await chromium.launch({executablePath,headless:true});
  async function session(username){
    const context=await browser.newContext({viewport:{width:1440,height:920},serviceWorkers:'block'});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===base)return route.continue();
      problems.push('外部请求 '+url.origin);
      return route.abort();
    });
    const page=await context.newPage();
    pages.push(page);
    page.setDefaultTimeout(7000);
    page.on('pageerror',e=>problems.push(e.message));
    page.on('response',r=>{
      if(r.status()>=400 && r.status()!==401)problems.push(r.status()+' '+new URL(r.url()).pathname);
    });
    await page.goto(base);
    const login=async pwd=>{
      await page.fill('#login-username',username);
      await page.fill('#login-password',pwd);
      await page.click('#login-submit');
    };
    await login(password);
    await page.locator('#logout,[name=oldPassword]').first().waitFor();
    if(await page.locator('[name=oldPassword]').isVisible()){
      const next=password+'x';
      await page.fill('[name=oldPassword]',password);
      for(const key of ['newPassword','confirmPassword'])await page.fill('[name='+key+']',next);
      await page.click('#page-form [type=submit]');
      await login(next);
    }
    await page.waitForSelector('#logout');
    return page;
  }
  const admin=await session('operator');
  await admin.click('[data-route=team]');
  async function create(action,fields,options={}){
    await admin.click('[data-action='+action+']');
    const form=admin.locator('#page-form');
    for(const [key,value] of Object.entries(fields))await form.locator('[name='+key+']').fill(value);
    for(const [key,value] of Object.entries(options))await form.locator('[name='+key+']').selectOption(value);
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
    await admin.getByText(fields.name,{exact:true}).first().waitFor({state:'attached'});
  }
  await create('new-department',{name:'研发部'});
  for(const [username,name,roleCode] of [['pmtest','张经理','pm'],['membertest','李协作','member']]){
    await create('new-member',{name,username,password},{departmentId:{label:'研发部'},roleCode});
  }
  const pm=await session('pmtest'),member=await session('membertest');
  console.log('空库建部门、建账号、独立登录通过');
  const {projectFlow}=await import('./project-browser.mjs');
  const result=await projectFlow(pm,member,base);
  console.log('项目、派发、任务进度通过');
  const {scheduleFlow}=await import('./schedule-browser.mjs');
  await scheduleFlow(pm,member,base,result);
  console.log('排期与事务转换通过');
  await pm.goto(base+'/#/dashboard');
  await pm.locator('.delivery').first().waitFor();
  await pm.click('.rail-toggle');
  assert.equal(await pm.locator('.rail-toggle').getAttribute('aria-expanded'),'false');
  await pm.click('.rail-toggle');
  await pm.setViewportSize({width:390,height:844});
  assert.ok(await pm.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await pm.setViewportSize({width:1440,height:920});
  if(process.env.DOC_SCREENSHOTS==='1'){
    for(const route of ['dashboard','tasks']){
      await pm.goto(base+'/#/'+route);
      await pm.locator('[data-route="'+route+'"].active').waitFor({state:'attached'});
      await pm.waitForLoadState('networkidle');
      await pm.screenshot({path:'docs/images/'+route+'.png',animations:'disabled',style:'.toast { visibility: hidden }'});
    }
  }
  await member.setViewportSize({width:390,height:844});
  for(const route of ['mobile-work','my-affairs','tasks']){
    await member.goto(base+'/#/'+route);
    await member.locator('[data-route="'+route+'"].active').waitFor({state:'attached'});
    await member.waitForLoadState('networkidle');
    assert.ok(await member.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' 手机页面溢出');
  }
  await create('new-member',{name:'王观察',username:'observer',password},{roleCode:'member'});
  const observer=await session('observer');
  const memberId=(await (await observer.request.get(base+'/api/v1/me')).json()).data.user.memberId;
  const csrf=(await (await pm.request.get(base+'/api/v1/me')).json()).data.csrfToken;
  const membership=base+'/api/v1/projects/'+result.projectId+'/members';
  const headers={'x-csrf-token':csrf};
  assert.equal((await pm.request.post(membership,{headers,data:{memberId}})).status(),200);
  await observer.goto(base+'/#/tasks');
  await observer.locator('.task-card[data-id="'+result.taskId+'"]').waitFor();
  assert.equal((await pm.request.delete(membership+'/'+memberId,{headers})).status(),200);
  const downloads=[];
  observer.on('download',file=>downloads.push(file.suggestedFilename()));
  await observer.click('[data-action=export-tasks]');
  await observer.locator('.toast').filter({hasText:'当前没有可导出的任务'}).waitFor();
  assert.equal((await observer.request.get(base+'/api/v1/tasks/'+result.taskId)).status(),404);
  const search=await observer.request.get(base+'/api/v1/search?q='+encodeURIComponent(result.title));
  assert.equal((await search.json()).data.total,0);
  await observer.keyboard.press('Control+k');
  await observer.fill('.palette input',result.title);
  await observer.locator('.hits').getByText('没有匹配的内容').waitFor();
  assert.equal(await observer.locator('.hits a').count(),0);
  await observer.keyboard.press('Escape');
  assert.deepEqual(downloads,[]);
  console.log('撤销访问后，旧看板无法继续导出，详情和搜索均不可见');
  await admin.click('#logout');
  await admin.waitForSelector('#login-form');
  console.log("服务端已检查客户端连接数",finishNetworkCheck());
  assert.deepEqual(problems,[]);
  console.log('移动端、退出和浏览器同源检查通过');
} catch(e){
  console.error(problems);
  for(const p of pages)console.error(p.url(),(await p.locator('body').innerText().catch(()=>'' )).slice(-350));
  throw e;
} finally {
  await browser?.close();
  await app?.close();
  await pg.close();
}
