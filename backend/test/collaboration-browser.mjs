import { observeConnections } from './outbound.mjs';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { cluster } from './cluster.mjs';
import { migrate } from '../dist/database.js';
import { createAdmin } from '../dist/identity.js';
import { createApp } from '../dist/app.js';

delete process.env.APP_ORIGIN;
process.env.COOKIE_SECURE = '0';
const pg = await cluster();
const uploadDir = join(pg.dir, 'uploads');
const sampleFile = join(pg.dir, 'm3-spec.txt');
await writeFile(sampleFile, 'M3 浏览器端到端上传下载验收文件内容', 'utf8');

const password = randomBytes(16).toString('hex');
const problems = [];
const finishNetworkCheck = observeConnections(problems, pg.dir, () => app?.server.address());
let app, browser;

try {
  await migrate(pg.pool);
  await createAdmin(pg.pool, 'operator', password, '管理员');
  app = await createApp(pg.pool, false, { uploadDir });
  const base = await app.listen({ host: '127.0.0.1', port: 0 });

  // Bootstrap users, project and task through the real API to keep the browser flow focused on M3 UI.
  async function apiClient(username) {
    let cookie = '', csrf = '';
    const send = async (method, path, payload) => {
      const res = await app.inject({
        method, url: '/api/v1' + path, payload,
        headers: { cookie, 'x-csrf-token': csrf }
      });
      const body = res.json();
      assert.equal(res.statusCode, 200, `${method} ${path} -> ${res.statusCode}: ${body?.message}`);
      if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].split(';')[0];
      if (body.data?.csrfToken) csrf = body.data.csrfToken;
      return body.data;
    };
    await send('POST', '/auth/login', { username, password });
    return send;
  }

  const adminApi = await apiClient('operator');
  const dep = await adminApi('POST', '/departments', { name: '研发中心' });
  await adminApi('POST', '/team/members', { name: '张经理', username: 'pm1', roleCode: 'pm', password, departmentId: dep.id });
  const devMember = await adminApi('POST', '/team/members', { name: '李开发', username: 'dev1', roleCode: 'member', password, departmentId: dep.id });
  await adminApi('POST', '/team/members', { name: '王外部', username: 'out1', roleCode: 'member', password });
  const pmApi = await apiClient('pm1');
  const project = await pmApi('POST', '/projects', { name: '星辰协作项目', memberIds: [devMember.id] });
  const collabTask=await pmApi('POST', '/tasks', { projectId: project.id, title: 'M3 联调任务', assigneeId: devMember.id, startDate: '2026-12-14', endDate: '2026-12-18' });

  const executablePath = process.env.CHROME_PATH || (process.platform === 'darwin'
    ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
    : '/usr/bin/chromium');
  browser = await chromium.launch({ executablePath, headless: true });

  async function openSession(username) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 920 }, acceptDownloads: true, serviceWorkers: 'block' });
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === base) return route.continue();
      problems.push('外部请求 ' + url.origin);
      return route.abort();
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    page.on('pageerror', e => problems.push('pageerror: ' + e.message));
    page.on('response', r => {
      if (r.status() >= 400 && r.status() !== 401) {
        problems.push(`${r.status()} ${new URL(r.url()).pathname}`);
      }
    });
    await page.goto(base);
    await page.fill('#login-username', username);
    await page.fill('#login-password', password);
    await page.click('#login-submit');
    await page.waitForSelector('#logout');
    return page;
  }

  const dev = await openSession('dev1');
  const pm = await openSession('pm1');
  const outsider = await openSession('out1');

  // 1. Requirement create, link same-project task, submit for review (Dev), review approve (PM)
  await dev.click('[data-route=requirements]');
  await dev.click('[data-action=new-req]');
  await dev.fill('#page-form [name=title]', '浏览器需求验收');
  await dev.fill('#page-form [name=description]', '验证项目内增改、关联任务与评审');
  await dev.locator('#page-form [name=taskIds]').first().check();
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.getByText('浏览器需求验收').first().click();
  await dev.click('[data-action=status-req]');
  await dev.locator('.badge', { hasText: '评审中' }).first().waitFor();

  await pm.click('[data-route=requirements]');
  await pm.getByText('浏览器需求验收').first().click();
  await pm.click('[data-action=review-req]');
  await pm.fill('#page-form [name=comment]', 'UI 评审通过');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await pm.locator('.badge', { hasText: '已通过' }).first().waitFor();

  // Outsider sees empty requirements
  await outsider.click('[data-route=requirements]');
  await outsider.getByText('暂无可用项目').waitFor();

  // 2. Timesheet create + submit (Dev) -> Approve (PM) -> Notification read (Dev)
  await dev.click('[data-route=timesheet]');
  await dev.click('[data-action=new-entry]');
  await dev.fill('#page-form [name=hours]', '3');
  await dev.fill('#page-form [name=description]', '开发 M3 前端页面');
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.click('[data-action=submit-entry]');
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.locator('.badge', { hasText: '待审批' }).first().waitFor();

  await pm.click('[data-route=approvals]');
  await pm.click('[data-action=approve-item]');
  await pm.fill('#page-form [name=comment]', '同意工时');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });

  await dev.click('[data-route=notifications]');
  await dev.getByText('同意工时').first().waitFor();
  await dev.click('[data-action=mark-all-read]');
  await dev.getByText('当前有 0 条未读消息').waitFor();

  // 3. Weekly report create & submit
  await dev.click('[data-route=timesheet]');
  await dev.getByRole('link', { name: '我的周报' }).click();
  await dev.click('[data-action=new-report]');
  await dev.fill('#page-form [name=summary]', '本周完成 M3 日常协作全模块');
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.click('[data-action=submit-report]');
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });

  // 4. Document upload (PM) -> download (Dev) -> isolated from Outsider
  await pm.click('[data-route=documents]');
  await pm.click('[data-action=upload-doc]');
  await pm.setInputFiles('#page-form [name=file]', sampleFile);
  await pm.fill('#page-form [name=title]', 'M3 规格附件');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await pm.getByText('M3 规格附件').waitFor();

  await dev.click('[data-route=documents]');
  await dev.getByText('M3 规格附件').waitFor();
  const [download] = await Promise.all([
    dev.waitForEvent('download'),
    dev.click('[data-action=download-doc]')
  ]);
  assert.equal(download.suggestedFilename(), 'm3-spec.txt');

  await outsider.click('[data-route=documents]');
  await outsider.getByText('暂无文档').waitFor();

  // 5. PRD, Knowledge, Announcements, Evaluations smoke check in UI
  await pm.click('[data-route=prd]');
  await pm.click('[data-action=new-prd]');
  await pm.fill('#page-form [name=title]', '协作工作台 PRD');
  await pm.fill('#page-form [name=content]', '核心规格说明');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await pm.getByText('协作工作台 PRD').waitFor();

  await pm.click('[data-route=knowledge]');
  await pm.click('[data-action=new-kb]');
  await pm.fill('#page-form [name=title]', '研发协作指南');
  await pm.fill('#page-form [name=content]', '团队日常协作最佳实践');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.click('[data-route=knowledge]');
  await dev.getByText('研发协作指南').waitFor();
  await dev.click('[data-action=toggle-fav]');

  await pm.click('[data-route=announcements]');
  await pm.click('[data-action=new-ann]');
  await pm.fill('#page-form [name=title]', 'M3 上线通知');
  await pm.fill('#page-form [name=content]', '日常协作功能已就绪');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.click('[data-route=announcements]');
  await dev.getByText('M3 上线通知').click();
  await dev.click('[data-action=comment-ann]');
  await dev.fill('#page-form [name=content]', '收到！');
  await dev.click('#page-form [type=submit]');
  await dev.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.getByText('收到！').waitFor();

  await pm.click('[data-route=evaluations]');
  await pm.click('[data-action=new-eval]');
  await pm.locator('#page-form [name=memberId]').selectOption({ label: '李开发' });
  await pm.fill('#page-form [name=period]', '2026-W50');
  await pm.fill('#page-form [name=comment]', '推进高效');
  await pm.click('#page-form [type=submit]');
  await pm.locator('#page-form').waitFor({ state: 'hidden' });
  await dev.click('[data-route=evaluations]');
  await dev.getByText('推进高效').waitFor();

  const capture=async (page,name)=>{
    if(process.env.DOC_SCREENSHOTS==='1')await page.screenshot({path:'docs/images/'+name+'.png',animations:'disabled',style:'.toast{visibility:hidden}'});
  };
  const detail=base+'/#/task-detail/'+collabTask.id;
  await dev.goto(detail);
  await dev.click('[data-action=watch-task]');
  await dev.getByText('取消关注',{exact:true}).waitFor();
  await pm.goto(detail);
  await pm.click('[data-action=new-discussion]');
  await pm.fill('#page-form [name=content]','请核对附件');
  await pm.check('#page-form [name=mentions][value="'+devMember.id+'"]');
  await pm.click('#page-form [type=submit]');
  await pm.getByText('请核对附件',{exact:true}).waitFor();
  await pm.click('[data-action=task-upload]');
  await pm.setInputFiles('#page-form [name=file]',{name:'样本.txt',mimeType:'text/plain',buffer:Buffer.from('demo')});
  await pm.click('#page-form [type=submit]');
  await pm.locator('[data-action=task-download]').waitFor();
  const fileId=await pm.locator('[data-action=task-download]').getAttribute('data-value');
  assert.equal((await outsider.request.get(base+'/api/v1/documents/'+fileId+'/download')).status(),404);
  await dev.goto(base+'/#/notifications?category=task&unread=1');
  await dev.getByText('有人在任务讨论中提到了你').waitFor();
  await dev.locator('tr').filter({hasText:'新附件'}).locator('[name=notice]').check();
  await capture(dev,'inbox');
  await dev.click('[data-action=mark-selected]');
  await dev.locator('tr').filter({hasText:'新附件'}).waitFor({state:'hidden'});
  await dev.click('[data-action=open-message]');
  await dev.locator('.discussion').getByText('回复',{exact:true}).click();
  await dev.fill('#page-form [name=content]','已确认');
  await dev.click('#page-form [type=submit]');
  await dev.locator('.discussion blockquote').waitFor();
  const downloaded=dev.waitForEvent('download');
  await dev.click('[data-action=task-download]');
  assert.equal((await downloaded).suggestedFilename(),'样本.txt');
  await dev.goto(base+'/#/dashboard');
  await dev.click('[data-action=custom-dashboard]');
  await capture(dev,'preferences');
  await dev.selectOption('#page-form [name=columns]','1');
  await dev.uncheck('[name=widgets][value=summary]');
  await dev.click('#page-form [type=submit]');
  await dev.locator('.single-desk').waitFor();
  await dev.reload();
  await dev.locator('.single-desk').waitFor();
  assert.equal(await dev.locator('.pulse').count(),0);
  console.log('任务提醒、附件、回复、选中已读、通知跳转和工作台布局持久化通过');
  finishNetworkCheck();
  assert.deepEqual(problems, [], '浏览器验收发现问题: ' + problems.join('; '));
  console.log('M3 协作浏览器验收通过');
} finally {
  await browser?.close().catch(() => {});
  await app?.close().catch(() => {});
  await pg.close().catch(() => {});
}
