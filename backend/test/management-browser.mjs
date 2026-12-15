import {chromium} from 'playwright-core';
import {randomBytes} from 'node:crypto';
import {readFile} from 'node:fs/promises';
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
  page=await browser.newPage({viewport:{width:1440,height:900},serviceWorkers:'block'});
  page.setDefaultTimeout(6000);
  await page.route('**/*',r=>{
    if(new URL(r.request().url()).origin===base)return r.continue();
    errors.push('意外外部请求');
    return r.abort();
  });
  page.on('pageerror',e=>errors.push(e.message));
  page.on('response',r=>{if(r.status()>=400&&r.status()!==401)errors.push(r.status()+' '+new URL(r.url()).pathname);});
  await page.goto(base);
  await page.fill('#login-username','operator');
  await page.fill('#login-password',password);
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
  await open('management');
  const tab=async label=>{
    await page.locator('.tabs').getByText(label,{exact:true}).click();
    await page.locator('.tabs .active').filter({hasText:label}).waitFor();
    await page.locator('.mg-page').waitFor();
  };
  await tab('项目模板');await click('new-template');
  await submit({name:'本地验收模板',title:'验收启动',estimatedHours:'10'});
  await click('apply-template');await submit({name:'本地项目'});
  await page.waitForURL('**/#/project-detail/*');
  await page.getByText('本地项目',{exact:true}).first().waitFor();
  await open('management');await tab('项目组合');await click('new-portfolio');
  await page.check('#page-form [name=projectId]');await submit({name:'本地组合',objective:'验收'});
  await page.getByText('本地组合',{exact:true}).first().waitFor();
  await tab('成本对账');
  await page.getByText('查看明细 →',{exact:true}).click();
  await click('new-rate');await submit({hourlyRate:'88.5'});
  await page.getByText('88.50',{exact:true}).first().waitFor();
  await click('new-expense');await submit({description:'差旅报销',amount:'32.5'});
  await page.getByText('差旅报销',{exact:true}).waitFor();
  await click('cost-budget');await submit({budget:'0.1'});
  await page.getByText('¥ 967.50',{exact:true}).first().waitFor();
  const exported=page.waitForEvent('download');await click('export-management');
  const file=await exported;
  assert.match(file.suggestedFilename(),/项目对账/);
  assert.match(await readFile(await file.path(),'utf8'),/本地项目,差旅,[\d-]+,差旅报销,,,,,32\.50/);
  await tab('资源负载');
  await page.locator('.mg-page tbody').getByText('超负载',{exact:true}).waitFor();
  for(const title of ['资源负载','交付报表','成本对账','项目模板','项目组合']){
    await tab(title);
    await page.setViewportSize({width:390,height:844});
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),title+' 窄屏溢出');
    await page.setViewportSize({width:1440,height:900});
  }
} catch(e) {
  console.error(errors,page?.url(),(await page?.locator('body').innerText().catch(()=>''))?.slice(-350));
  throw e;
} finally {
  finish();
  try { await browser?.close(); } finally { try { await app?.close(); } finally { await pg.close(); } }
}
assert.deepEqual(errors,[]);
console.log('管理模板、创建项目、组合、费率、费用、预算、导出内容、负载、五个窄屏子页面及同源检查通过');
