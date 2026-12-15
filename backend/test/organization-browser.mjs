// After npm run build, run node test/organization-browser.mjs. Set CHROME_PATH to use another Chromium binary.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { chromium } from 'playwright-core';
import { cluster } from './cluster.mjs';
import { migrate } from '../dist/database.js';
import { createAdmin } from '../dist/identity.js';
import { createApp } from '../dist/app.js';

delete process.env.APP_ORIGIN;
process.env.COOKIE_SECURE='0';

const pg=await cluster();
const password=randomBytes(18).toString('hex');
const problems=[];
let app,browser,admin;
try {
  await migrate(pg.pool);
  await createAdmin(pg.pool,'test-admin',password,'测试管理员');
  app=await createApp(pg.pool);
  const base=await app.listen({host:'127.0.0.1',port:0});
  const launch=process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'};
  browser=await chromium.launch({...launch,headless:true});

  async function session(username) {
    const context=await browser.newContext({viewport:{width:1440,height:920},serviceWorkers:'block'});
    await context.route('**/*',route=>{
      const url=new URL(route.request().url());
      if(url.origin===base)return route.continue();
      problems.push('外部请求 '+url.origin);
      return route.abort();
    });
    const page=await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror',e=>problems.push(e.message));
    page.on('response',response=>{
      const path=new URL(response.url()).pathname;
      if(response.status()>=400 && !(response.status()===401&&path==='/api/v1/me')) {
        problems.push(response.status()+' '+path);
      }
    });
    await page.goto(base);
    await page.fill('#login-username',username);
    await page.fill('#login-password',password);
    await page.click('#login-submit');
    await page.waitForSelector('#logout');
    return page;
  }

  admin=await session('test-admin');
  async function verifyAccess(page,role){
    const manages=role!=='member';
    const privileged=role==='admin';
    for(const [route,visible] of Object.entries({testing:true,tenders:true,management:manages,connectors:privileged})){
      assert.equal(await page.locator('[data-route="'+route+'"]').count(),Number(visible),role+' '+route);
    }
    for(const [path,allowed] of Object.entries({'management/reports':manages,'management/costs':privileged,connectors:privileged})){
      const response=await page.request.get(base+'/api/v1/'+path);
      assert.equal(response.status(),allowed?200:403,role+' '+path);
    }
    if(manages){
      await page.goto(base+'/#/management?tab=costs');
      await page.locator('.mg-page').waitFor();
      assert.equal(await page.getByText('成本对账',{exact:true}).count()>0,privileged);
    }
  }
  await verifyAccess(admin,'admin');
  const target=async (path,heading)=>{
    await admin.goto(base+'/#/'+path);
    await admin.getByRole('heading',{name:heading,exact:true}).waitFor();
  };
  const popup=async (selector,values={},choices={},toggles=[])=>{
    await admin.locator(selector).first().click();
    const form=admin.locator('#page-form');
    for(const [name,value] of Object.entries(values))await form.locator('[name='+name+']').fill(value);
    for(const [name,value] of Object.entries(choices))await form.locator('[name='+name+']').selectOption(value);
    for(const name of toggles)await form.locator(name).first().click();
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
    await admin.waitForSelector('.page-body[aria-busy=false]');
  };
  const visible=text=>admin.locator('.page-body').getByText(text,{exact:true}).first().waitFor();

  await admin.click('[data-route=team]');
  await popup('[data-action=new-department]',{name:'测试部门'});
  await visible('测试部门');
  for(const roleCode of ['pm','member']){
    const username='test-'+roleCode;
    await popup('[data-action=new-member]',{name:username,username,password},{departmentId:{label:'测试部门'},roleCode});
    await visible(username);
    const page=await session(username);
    assert.equal(await page.locator('[data-route=admin-center]').count(),0);
    await verifyAccess(page,roleCode);
    await page.context().close();
  }
  await popup('[data-action=new-member]',{name:'测试档案'});
  await popup('[data-action=new-account]',{username:'test-trainee',password});
  await target('admin-center?tab=accounts','账号列表 · 4');
  const trainee='tr:has-text("test-trainee") ';
  await popup(trainee+'[data-action=edit-account]',{},{},['[name=enabled]']);
  await visible('已停用');
  await popup(trainee+'[data-action=edit-account]',{},{},['[name=enabled]']);
  await popup(trainee+'[data-action=reset-password]',{password:password+'a'});
  await visible('待改密');
  console.log('空库创建部门、成员、账号、独立登录、停用、启用、重置密码通过');

  await target('admin-center?tab=roles','角色与授权');
  await popup('[data-action=edit-role]',{name:'测试巡查员'},{dataScope:'self'},['[name=actions][value="task:view"]']);
  await visible('测试巡查员');
  await target('admin-center?tab=menus','菜单管理');
  await popup('[data-action=edit-menu][data-value=team]',{name:'我的团队',sortOrder:'51'});
  await visible('我的团队');
  await admin.locator('[data-route=team]').getByText('我的团队').waitFor();
  await target('admin-center?tab=dictionaries','数据字典');
  await popup('table [data-action=edit-dictionary]',{label:'待安排'});
  await visible('待安排');
  await popup('.board-toolbar [data-action=edit-dictionary]',{group:'colors',value:'red',label:'红色'});
  await visible('红色');
  await target('admin-center?tab=settings','工作区设置');
  await popup('[data-action=edit-settings]',{workspaceName:'测试工作区'});
  await admin.locator('.brand-title').getByText('测试工作区',{exact:true}).waitFor();
  await target('work-item-config','项目自定义字段');
  await popup('[data-action=edit-field]',{key:'quantity',label:'数量'});
  await visible('数量');
  await popup('table [data-action=edit-field]',{},{type:'number'},['[name=required]']);
  await visible('必填');
  await popup('table [data-action=remove-field]');
  await visible('暂无项目自定义字段');
  await target('team','成员名册 · 4');
  await popup('tr:has-text("测试档案") [data-action=offboard]');
  await target('admin-center?tab=audit','操作审计');
  await visible('办理离职');

  await admin.setViewportSize({width:390,height:844});
  for(const route of ['team','team?tab=departments','admin-center?tab=roles','admin-center?tab=dictionaries','admin-center?tab=audit','work-item-config']){
    await admin.goto(base+'/#/'+route);
    await admin.waitForLoadState('networkidle');
    await admin.locator('.page-body[aria-busy=false] .board').first().waitFor();
    assert.ok(await admin.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' 手机页面溢出');
  }
  assert.deepEqual(problems,[]);
  console.log('角色、菜单、字典、配置、自定义字段、离职、审计、窄屏浏览器流程通过');
} catch(e) {
  console.error(problems);
  if(admin)console.error(admin.url(),(await admin.locator('body').innerText().catch(()=>'')).slice(-400));
  throw e;
} finally {
  await browser?.close();
  await app?.close();
  await pg.close();
}
