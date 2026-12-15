import {chromium} from 'playwright-core';
import {randomBytes} from 'node:crypto';
import assert from 'node:assert/strict';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';
import {observeConnections} from './outbound.mjs';

delete process.env.APP_ORIGIN;
process.env.COOKIE_SECURE='0';
const pg=await cluster(), errors=[];
let app,browser,page;
const finish=observeConnections(errors,pg.dir,()=>app?.server.address());
try{
  await migrate(pg.pool);
  const password=randomBytes(18).toString('hex');
  await createAdmin(pg.pool,'operator',password,'验收管理员');
  app=await createApp(pg.pool);
  const base=await app.listen({host:'127.0.0.1',port:0});
  browser=await chromium.launch({executablePath:process.env.CHROME_PATH||(process.platform==='darwin'?'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome':'/usr/bin/chromium')});
  page=await browser.newPage({viewport:{width:1440,height:900}});
  page.setDefaultTimeout(6000);
  await page.route('**/*',r=>{
    if(new URL(r.request().url()).origin===base)return r.continue();
    errors.push('意外外部请求');
    return r.abort();
  });
  page.on('pageerror',e=>errors.push(e.message));
  let beforeLogin=true;
  page.on('response',r=>{if(r.status()>=400&&!(beforeLogin&&r.status()===401))errors.push(r.status()+' '+new URL(r.url()).pathname);});
  await page.goto(base);
  await page.fill('#login-username','operator');
  await page.fill('#login-password',password);
  beforeLogin=false;
  await page.click('#login-submit');
  const click=action=>page.click('[data-action="'+action+'"]');
  const open=route=>page.click('[data-route="'+route+'"]');
  async function submit(values={}){
    const form=page.locator('#page-form');
    for(const [key,val] of Object.entries(values)){
      const input=form.locator('[name="'+key+'"]');
      if(await input.evaluate(x=>x.tagName==='SELECT'))await input.selectOption(val);
      else await input.fill(val);
    }
    await form.locator('[type=submit]').click();
    await form.waitFor({state:'hidden'});
  }
  await open('projects');
  await click('new-project');
  await submit({name:'系统验收项目'});
  await page.getByRole('link',{name:'系统验收项目',exact:true}).waitFor();
  await open('testing');
  await click('new-plan');
  await submit({title:'版本回归'});
  await click('new-case');
  await submit({title:'附件保留',steps:'重启后下载',expected:'字节一致'});
  await click('run-case');
  await submit({result:'fail',note:'找不到附件'});
  await page.getByRole('link',{name:'处理缺陷'}).click();
  await click('fix-bug');
  await submit({note:'挂载附件卷'});
  await click('retest-bug');
  await submit({result:'pass',note:'下载成功'});
  await click('close-plan');
  await submit();
  await page.reload();
  await page.getByText('版本回归 · 已结束').first().waitFor();
  await page.getByRole('link',{name:'执行记录'}).click();
  await page.getByText('下载成功',{exact:true}).waitFor();
  console.log('计划、执行失败转缺陷、修复、复测、结束与刷新通过');
  await open('management');
  const tab=name=>page.getByRole('link',{name,exact:true}).first().click();
  await tab('成本对账');
  await tab('查看明细 →');
  await click('new-expense');
  await submit({amount:'123.45',description:'测试设备租赁'});
  await page.getByText('测试设备租赁',{exact:true}).waitFor();
  await tab('项目组合');
  await click('new-portfolio');
  await page.locator('#page-form [name=projectId]').first().check();
  await submit({name:'交付项目组'});
  await page.getByText('交付项目组',{exact:true}).first().waitFor();
  await tab('项目模板');
  await click('new-template');
  await submit({name:'验收模板',title:'检查交付清单'});
  await click('apply-template');
  await submit({name:'从模板新建的项目'});
  await page.waitForURL('**/#/project-detail/*');
  await open('tasks');
  await page.getByText('检查交付清单',{exact:true}).first().waitFor();
  console.log('费用记账、项目组合及从模板创建真实任务通过');
  await open('connectors');
  const toggle=page.locator('[data-action="configure-connector"][data-value="automation"]');
  for(const enabled of [true,false]){
    await toggle.click();
    const box=page.locator('#page-form [name=enabled]');
    assert.equal(await box.isChecked(),!enabled);
    await box.setChecked(enabled);
    await submit();
    await toggle.locator('xpath=ancestor::tr').getByText(enabled?'已启用':'已关闭',{exact:true}).waitFor();
  }
  console.log('事件自动化默认关闭，启用及停用通过');
  await open('tenders');
  await click('new-tenders');
  await submit({title:'公开招标验收',endDate:'2028-04-01'});
  await page.getByText('公开招标验收',{exact:true}).first().waitFor();
  await page.goto(base+'/#/tenders?tab=maps');
  await click('new-maps');
  await submit({title:'项目范围脑图'});
  await click('map-edit');
  await page.click('[data-operation=child]');
  await submit({nodeTitle:'业务范围'});
  await page.locator('.map-node').filter({hasText:'业务范围'}).first().waitFor();
  await page.reload();
  await page.locator('.map-node').filter({hasText:'业务范围'}).first().waitFor();
  console.log('新建标书、编辑脑图、刷新后节点保留通过');
  for(const route of ['testing','management','tenders','connectors']){
    await open(route);
    await page.locator('[data-route="'+route+'"].active').waitFor();
    await page.locator('.page-body h1').first().waitFor();
    await page.setViewportSize({width:390,height:844});
    await page.waitForLoadState('networkidle');
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),route+' 窄屏溢出');
    await page.setViewportSize({width:1440,height:900});
    console.log(route,await page.locator('.page-body h1').first().innerText());
  }
  finish();
  assert.deepEqual(errors,[]);
} catch(e) {
  console.error(errors,page?.url(),(await page?.locator('body').innerText()).slice(-350));
  throw e;
} finally {
  await browser?.close();await app?.close();await pg.close();
}
