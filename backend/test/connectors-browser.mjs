import {chromium} from 'playwright-core';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {cluster} from './cluster.mjs';
import {migrate} from '../dist/database.js';
import {createAdmin} from '../dist/identity.js';
import {createApp} from '../dist/app.js';
for(const key of Object.keys(process.env))if(key.startsWith('CONNECTOR_'))delete process.env[key];
delete process.env.APP_ORIGIN;
process.env.COOKIE_SECURE='0';
process.env.NODE_ENV='test';
const pg=await cluster(),errors=[];
let browser,page,app;
const fake=createServer(async(req,res)=>{
 res.setHeader('Content-Type','application/json');
 const data=req.url==='/ai'?{choices:[{message:{content:'模拟模型结果'}}]}:req.url==='/feed'?{items:[{title:'模拟信息源',id:'test'}]}:{errcode:0};
 res.end(JSON.stringify(data));
});
try {
 await new Promise(r=>fake.listen(0,'127.0.0.1',r));
 const base='http://127.0.0.1:'+fake.address().port;
 Object.assign(process.env,{CONNECTOR_AI_URL:base+'/ai',CONNECTOR_AI_MODEL:'local',CONNECTOR_FEED_URL:base+'/feed',CONNECTOR_WECOM_URL:base+'/robot'});
 const password=randomUUID();
 await migrate(pg.pool); await createAdmin(pg.pool,'local-test',password,'测试管理员');
 app=await createApp(pg.pool);
 const url=await app.listen({host:'127.0.0.1',port:0});
 const executable=process.env.CHROME_PATH?{executablePath:process.env.CHROME_PATH}:{channel:'chrome'};
 browser=await chromium.launch({...executable,headless:true});
 page=await browser.newPage({viewport:{width:1360,height:920}});
 await page.route('**/*',r=>{if(new URL(r.request().url()).origin===url)return r.continue();errors.push('外部请求');return r.abort();});
 page.setDefaultTimeout(10000);
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',r=>{if(r.status()>=400&&r.status()!==401)errors.push([r.status(),r.url()]);});
 await page.goto(url);
 await page.fill('#login-username','local-test');
 await page.fill('#login-password',password);
 await page.click('#login-submit');
 await page.click('[data-route=connectors]');
 const popup=async (selector,fill={},choose={},checked=[])=>{
  await page.click(selector);
  const form=page.locator('#page-form');
  for(const [name,value] of Object.entries(fill))await form.locator('[name='+name+']').fill(value);
  for(const [name,value] of Object.entries(choose))await form.locator('[name='+name+']').selectOption(value);
  for(const name of checked)await form.locator('[name='+name+']').check();
  await form.locator('[type=submit]').click();
  await form.waitFor({state:'hidden'});
 };
 const tab=async key=>page.click('.tabs a[href="#/connectors?tab='+key+'"]');
 const visible=async text=>page.getByText(text,{exact:true}).first().waitFor();
 for(const key of ['automation','ai','feed','wecom'])await popup('[data-action=configure-connector][data-value="'+key+'"]',{}, {},['enabled']);
 await tab('rules');
 await popup('[data-action=new-rule]',{name:'状态变化测试'},{event:'task.status_changed',channel:'wecom',statusFilter:'completed'},['enabled']);
 await visible('状态变化测试');
 await tab('ai');
 await popup('[data-action=send-connector][data-value=ai]',{text:'会话测试'});
 await visible('模拟模型结果');
 await popup('[data-action=continue-chat]',{text:'会话跟进'});
 await visible('会话跟进');
 await visible('继续提问');
 await tab('feed');
 await popup('[data-action=send-connector][data-value=feed]');
 await visible('读取 1 条内容');
 await tab('feed');
 await visible('模拟信息源');
 await popup('[data-action=edit-interests]',{terms:'模拟'});
 await visible('模拟信息源');
 await tab('bindings');
 await visible('未绑定');
 await page.setViewportSize({width:390,height:844});
 for(const key of ['rules','ai','feed','bindings','history','settings']){
  await page.goto(url+'/#/connectors?tab='+key);
  await page.waitForLoadState('networkidle');
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),key+' 页面溢出');
 }
 assert.deepEqual(errors,[]);
 console.log('真实本地浏览器服务开关、规则建立、对话续问、信息源、关注词、企微绑定列表、移动宽度通过');
} catch(e) {console.error(errors,page?.url(),(await page?.locator('body').innerText()).slice(-500));throw e}
finally{await browser?.close();await app?.close();await pg.close();fake.closeAllConnections();await new Promise(resolve=>fake.close(resolve));}
