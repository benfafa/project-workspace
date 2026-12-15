import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chromium} from 'playwright-core';
import {demo} from './demo.mjs';

const session=await demo();
let browser;
try{
  browser=await chromium.launch(process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'});
  const page=await browser.newPage({timezoneId:'Asia/Shanghai',viewport:{width:1440,height:960}});
  const errors=[];
  page.setDefaultTimeout(8000);
  page.on('pageerror',e=>errors.push(e.message));
  await page.goto(session.url);
  await page.fill('#login-username','demo');
  await page.fill('#login-password',session.password);
  await page.click('#login-submit');
  await page.locator('.delivery').first().waitFor();
  assert.equal(await page.locator('.delivery').count(),3);
  await page.locator('a.delivery').filter({hasText:'星港 · 客户服务台'}).click();
  await page.locator('.project-pulse').waitFor();
  const pulse=await page.locator('.project-pulse strong').allTextContents();
  assert.deepEqual(pulse,['38%','5','1','16 h']);
  assert.equal(await page.locator('.project-step').count(),3);
  assert.equal(await page.locator('.project-focus progress').count(),4);
  if(process.env.DOC_SCREENSHOTS==='1'){
    await page.screenshot({path:'docs/images/project.png',animations:'disabled',style:'.toast { visibility:hidden }'});
  }
  await page.setViewportSize({width:390,height:844});
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.getByRole('link',{name:'查看全部',exact:true}).first().click();
  await page.locator('tbody').getByText('交付验收',{exact:true}).waitFor();
  assert.deepEqual(errors,[]);
}finally{
  await browser?.close();
  await session.close();
}
assert.ok(!existsSync(session.dir));
console.log('临时演示、项目进度与工时、里程碑跳转、窄屏和清理通过');
