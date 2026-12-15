import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { cluster } from './cluster.mjs';
import { migrate, assertMigrated } from '../dist/database.js';
import { createAdmin } from '../dist/identity.js';
import { createApp } from '../dist/app.js';

function multipartPayload(fields, file) {
  const boundary = '----WorkspaceTestBoundary' + randomBytes(8).toString('hex');
  const chunks = [];
  for (const [key, val] of Object.entries(fields)) {
    chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${key}"\r\n\r\n${val}\r\n`));
  }
  if (file) {
    chunks.push(Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="${file.field || 'file'}"; filename="${file.filename}"\r\n` +
      `Content-Type: ${file.contentType || 'application/octet-stream'}\r\n\r\n`
    ));
    chunks.push(Buffer.isBuffer(file.content) ? file.content : Buffer.from(file.content));
    chunks.push(Buffer.from('\r\n'));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks)
  };
}

test('M3 日常协作：需求、工时审批、通知、周报、文档、PRD、知识、公告与评价', async t => {
  const pg = await cluster();
  const uploadDir = join(pg.dir, 'uploads');
  let app;
  t.after(async () => {
    try { await app?.close(); } finally { await pg.close(); }
  });

  const pwd = randomBytes(16).toString('hex');
  await t.test('增量迁移幂等且 M3 业务表初始为空', async () => {
    const applied = await migrate(pg.pool);
    assert.ok(applied.includes('004_collaboration.sql'));
    assert.deepEqual(await migrate(pg.pool), []);
    await assertMigrated(pg.pool);
    const m3Tables = [
      'requirements', 'requirement_tasks', 'requirement_reviews', 'weekly_reports',
      'approvals', 'notifications', 'documents', 'prds',
      'knowledge_articles', 'knowledge_favorites', 'knowledge_recommendations',
      'announcements', 'announcement_reads', 'announcement_comments', 'evaluations'
    ];
    for (const tbl of m3Tables) {
      assert.equal((await pg.pool.query('SELECT count(*)::int AS n FROM ' + tbl)).rows[0].n, 0, tbl);
    }
    await createAdmin(pg.pool, 'sysadmin', pwd, '系统管理员');
  });

  app = await createApp(pg.pool, false, { uploadDir });

  function makeClient() {
    let cookie = '', csrf = '';
    const fn = async (method, path, payload, expected = 200) => {
      const res = await app.inject({
        method, url: '/api/v1' + path,
        headers: { cookie, 'x-csrf-token': csrf },
        payload
      });
      const body = res.json();
      assert.equal(res.statusCode, expected, `${method} ${path} -> ${res.statusCode}: ${body?.message}`);
      assert.equal(body.code, expected);
      if (res.headers['set-cookie']) cookie = res.headers['set-cookie'].split(';')[0];
      if (body.data?.csrfToken) csrf = body.data.csrfToken;
      return body.data;
    };
    fn.raw = (method, path, payload, headers = {}) => app.inject({
      method, url: '/api/v1' + path,
      headers: { cookie, 'x-csrf-token': csrf, ...headers },
      payload
    });
    return fn;
  }

  const admin = makeClient(), pm = makeClient(), dev = makeClient(), outsider = makeClient();
  const signIn = (c, username) => c('POST', '/auth/login', { username, password: pwd });
  await signIn(admin, 'sysadmin');

  const depA = await admin('POST', '/departments', { name: '研发部' });
  const depB = await admin('POST', '/departments', { name: '市场部' });
  const pmUser = await admin('POST', '/team/members', { name: '张经理', username: 'pm1', roleCode: 'pm', password: pwd, departmentId: depA.id });
  const devUser = await admin('POST', '/team/members', { name: '李开发', username: 'dev1', roleCode: 'member', password: pwd, departmentId: depA.id });
  const outUser = await admin('POST', '/team/members', { name: '王外部', username: 'out1', roleCode: 'member', password: pwd, departmentId: depB.id });

  await signIn(pm, 'pm1');
  await signIn(dev, 'dev1');
  await signIn(outsider, 'out1');

  const projA = await pm('POST', '/projects', { name: '核心平台', memberIds: [devUser.id] });
  const projB = await admin('POST', '/projects', { name: '隔离项目', memberIds: [outUser.id] });
  const taskA = await pm('POST', '/tasks', { projectId: projA.id, title: '接口开发', assigneeId: devUser.id, startDate: '2026-12-14', endDate: '2026-12-18' });
  const taskB = await admin('POST', '/tasks', { projectId: projB.id, title: '隔离任务', assigneeId: outUser.id });

  let reqA;
  await t.test('完整需求管理：增改、同项目任务关联、评审流转与项目隔离', async () => {
    // Reject cross-project task on create
    await dev('POST', '/requirements', { projectId: projA.id, title: '非法跨项目', taskIds: [taskB.id] }, 400);
    // Create requirement in projA
    reqA = await dev('POST', '/requirements', {
      projectId: projA.id, title: '单点登录需求', description: '支持同源会话',
      priority: 'high', assigneeId: devUser.id, reviewerId: pmUser.id, taskIds: [taskA.id]
    });
    assert.match(reqA.code, /^REQ-/);
    assert.equal(reqA.proposerId, devUser.id);
    assert.deepEqual(reqA.taskIds, [taskA.id]);
    assert.equal(reqA.tasks.length, 1);

    // Partial update preserves description & tasks; version conflict returns 409
    await dev('PATCH', '/requirements/' + reqA.id, { title: '错误版本', version: 99 }, 409);
    reqA = await dev('PUT', '/requirements/' + reqA.id, { title: '单点登录与会话需求', version: reqA.version });
    assert.equal(reqA.description, '支持同源会话');
    assert.deepEqual(reqA.taskIds, [taskA.id]);

    // Outsider cannot see or access projA requirements
    assert.deepEqual(await outsider('GET', '/requirements'), []);
    await outsider('GET', '/requirements/' + reqA.id, undefined, 404);
    await outsider('GET', '/projects/' + projA.id + '/requirements', undefined, 404);

    // Submit for review -> PM gets notification
    reqA = await dev('PATCH', '/requirements/' + reqA.id + '/status', { status: 'reviewing', version: reqA.version });
    assert.equal(reqA.status, 'reviewing');
    const pmNotifs = await pm('GET', '/notifications?unread=1');
    assert.ok(pmNotifs.items.some(n => n.targetId === reqA.id && n.category === 'requirement'));

    // Proposer cannot self-review
    await dev('POST', '/requirements/' + reqA.id + '/review', { decision: 'approved', version: reqA.version }, 403);

    // PM returns changes_requested -> back to draft -> dev resubmits -> PM approves
    reqA = await pm('POST', '/requirements/' + reqA.id + '/review', { decision: 'changes_requested', comment: '补充验收标准', version: reqA.version });
    assert.equal(reqA.status, 'draft');
    assert.equal(reqA.reviews.length, 1);
    reqA = await dev('PATCH', '/requirements/' + reqA.id + '/status', { status: 'reviewing', version: reqA.version });
    reqA = await pm('POST', '/requirements/' + reqA.id + '/review', { decision: 'approved', comment: '评审通过', version: reqA.version });
    assert.equal(reqA.status, 'approved');
    assert.equal(reqA.reviews.length, 2);

    // Link/unlink task checks
    await dev('POST', '/requirements/' + reqA.id + '/tasks', { taskIds: [taskB.id] }, 400);
    reqA = await dev('DELETE', '/requirements/' + reqA.id + '/tasks/' + taskA.id);
    assert.deepEqual(reqA.taskIds, []);
    reqA = await dev('POST', '/requirements/' + reqA.id + '/tasks', { taskId: taskA.id });
    assert.deepEqual(reqA.taskIds, [taskA.id]);

    // Regression: member without department + self-scoped role creating/updating requirement with reviewerId & taskIds
    const selfRole = await admin('POST', '/roles', {
      code: 'self_collab', name: '仅本人协作', dataScope: 'self',
      menus: ['projects', 'tasks', 'requirements'],
      actions: ['project:view', 'task:view', 'requirement:view', 'requirement:create', 'requirement:edit']
    });
    const selfMember = await admin('POST', '/team/members', {
      name: '无部门自范围成员', username: 'self1', roleCode: selfRole.code, password: pwd
    });
    const selfClient = makeClient();
    await signIn(selfClient, 'self1');
    await pm('POST', '/projects/' + projA.id + '/members', { memberId: selfMember.id });
    const selfTask = await pm('POST', '/tasks', { projectId: projA.id, title: '自范围任务', assigneeId: selfMember.id });
    let selfReq = await selfClient('POST', '/requirements', {
      projectId: projA.id, title: '无部门成员需求', reviewerId: pmUser.id, taskIds: [selfTask.id]
    });
    assert.deepEqual(selfReq.taskIds, [selfTask.id]);
    assert.equal(selfReq.tasks.length, 1);
    // Update requirement under scope='self' (must not hit $3 placeholder skip and must preserve hidden task links)
    await pm('POST', '/requirements/' + selfReq.id + '/tasks', { taskId: taskA.id });
    selfReq = await selfClient('PATCH', '/requirements/' + selfReq.id, {
      title: '无部门成员需求已改', taskIds: [], version: selfReq.version
    });
    assert.deepEqual(selfReq.taskIds, []);
    const pmViewSelfReq = await pm('GET', '/requirements/' + selfReq.id);
    assert.deepEqual(pmViewSelfReq.taskIds, [taskA.id]);
    await selfClient('DELETE', '/requirements/' + selfReq.id);
    await pm('DELETE', '/projects/' + projA.id + '/members/' + selfMember.id, undefined, 409); // still assigned selfTask
  });

  await t.test('工时填报、提交与另一人审批、驳回重提与站内通知', async () => {
    const entry = await dev('POST', '/timesheet', { taskId: taskA.id, workDate: '2026-12-14', hours: 3.5, description: '编写接口' });
    assert.equal(entry.status, 'draft');
    assert.equal(entry.minutes, 210);

    // Cannot submit to self
    await dev('POST', '/timesheet/' + entry.id + '/submit', { approverId: devUser.id }, 400);

    // Submit to PM
    const submitted = await dev('POST', '/timesheet/' + entry.id + '/submit', { approverId: pmUser.id, version: entry.version });
    assert.equal(submitted.status, 'submitted');
    assert.ok(submitted.approvalId);

    // Locked after submit
    await dev('PUT', '/timesheet/' + entry.id, { hours: 4, version: submitted.version }, 409);
    await dev('DELETE', '/timesheet/' + entry.id, undefined, 409);

    // Applicant cannot approve own approval; outsider cannot approve
    await dev('POST', '/approvals/' + submitted.approvalId + '/approve', {}, 403);
    await outsider('POST', '/approvals/' + submitted.approvalId + '/approve', {}, 403);

    // PM sees pending approval and rejects with comment
    const pending = await pm('GET', '/approvals?tab=pending');
    assert.ok(pending.some(a => a.id === submitted.approvalId && a.canApprove));
    await pm('POST', '/approvals/' + submitted.approvalId + '/reject', { comment: '请细化说明' });

    // Duplicate decision fails with 409
    await pm('POST', '/approvals/' + submitted.approvalId + '/approve', {}, 409);

    // Dev sees rejected timesheet + notification, edits and resubmits
    const mineAfterReject = await dev('GET', '/timesheet/mine');
    const rejectedEntry = mineAfterReject.find(e => e.id === entry.id);
    assert.equal(rejectedEntry.status, 'rejected');
    assert.equal(rejectedEntry.reviewComment, '请细化说明');

    const edited = await dev('PUT', '/timesheet/' + entry.id, {
      hours: 4, description: '完成接口与单测', version: rejectedEntry.version
    });
    assert.equal(edited.status, 'draft');
    const resubmitted = await dev('POST', '/timesheet/' + entry.id + '/submit', { approverId: pmUser.id, version: edited.version });
    await pm('POST', '/approvals/' + resubmitted.approvalId + '/approve', { comment: '核对无误' });

    const finalEntry = (await dev('GET', '/timesheet/mine')).find(e => e.id === entry.id);
    assert.equal(finalEntry.status, 'approved');

    // Notifications: mark single read (idempotent), outsider 404, read-all
    const devNotifs = await dev('GET', '/notifications');
    assert.ok(devNotifs.unreadCount >= 2);
    const firstId = devNotifs.items[0].id;
    await outsider('PUT', '/notifications/' + firstId + '/read', {}, 404);
    const r1 = await dev('PUT', '/notifications/' + firstId + '/read', {});
    const r2 = await dev('PUT', '/notifications/' + firstId + '/read', {});
    assert.equal(r1.unreadCount, r2.unreadCount);
    const allRead = await dev('PUT', '/notifications/read-all', {});
    assert.equal(allRead.unreadCount, 0);
  });

  let reportA;
  await t.test('周报周期唯一、提交审批锁定与团队排期聚合', async () => {
    reportA = await dev('POST', '/member-weekly-reports', {
      weekStart: '2026-12-14', weekEnd: '2026-12-20',
      summary: '完成 M3 核心需求与接口', nextPlan: '推进联调与验收', risks: '无'
    });
    assert.equal(reportA.loggedHours, 4);
    // Duplicate week rejected
    await dev('POST', '/member-weekly-reports', { weekStart: '2026-12-14', summary: '重复' }, 409);

    const subRep = await dev('POST', '/member-weekly-reports/' + reportA.id + '/submit', {
      approverId: pmUser.id, version: reportA.version
    });
    assert.equal(subRep.status, 'submitted');
    assert.ok(subRep.approvalId);
    await dev('PUT', '/member-weekly-reports/' + reportA.id, { summary: '锁定不可改', version: subRep.version }, 409);

    await pm('POST', '/approvals/' + subRep.approvalId + '/approve', { comment: '周报清晰' });
    const mineRep = await dev('GET', '/member-weekly-reports/mine');
    assert.equal(mineRep[0].status, 'approved');

    // Weekly report appears in team-schedule for PM/dev, hidden from outsider
    const sched = await pm('GET', '/team-schedule?from=2026-12-14&to=2026-12-20&groupBy=member');
    assert.ok(sched.groups.some(g => g.tasks.some(item => item.level === 'weekly_report' && item.id === reportA.id)));
    const outSched = await outsider('GET', '/team-schedule?from=2026-12-14&to=2026-12-20&groupBy=member');
    assert.ok(!outSched.groups.some(g => g.tasks.some(item => item.id === reportA.id)));
  });

  let docProjectId;
  await t.test('文档附件上传下载、项目撤权隔离与删除', async () => {
    const content = Buffer.from('独立版 M3 项目设计说明书内容 - SHA256 校验测试');
    const mp = multipartPayload(
      { title: '架构设计书', visibility: 'project', projectId: projA.id, category: 'design', description: '核心文档' },
      { filename: 'design-spec.txt', contentType: 'text/plain', content }
    );
    const upRes = await pm.raw('POST', '/documents', mp.payload, { 'content-type': mp.contentType });
    assert.equal(upRes.statusCode, 200, upRes.body);
    const doc = upRes.json().data;
    docProjectId = doc.id;
    assert.equal(doc.sizeBytes, content.length);

    // Project member can download exact bytes
    const dlDev = await dev.raw('GET', '/documents/' + doc.id + '/download');
    assert.equal(dlDev.statusCode, 200);
    assert.deepEqual(dlDev.rawPayload, content);

    // Outsider cannot see or download project doc
    assert.ok(!(await outsider('GET', '/documents')).some(d => d.id === doc.id));
    const dlOut = await outsider.raw('GET', '/documents/' + doc.id + '/download');
    assert.equal(dlOut.statusCode, 404);

    // Personal doc visible only to uploader & admin
    const personalMp = multipartPayload(
      { title: '个人笔记', visibility: 'personal' },
      { filename: 'note.txt', contentType: 'text/plain', content: 'private note' }
    );
    const pDoc = (await dev.raw('POST', '/documents', personalMp.payload, { 'content-type': personalMp.contentType })).json().data;
    assert.equal((await pm.raw('GET', '/documents/' + pDoc.id + '/download')).statusCode, 404);
    assert.equal((await dev.raw('GET', '/documents/' + pDoc.id + '/download')).statusCode, 200);

    // Public doc visible to outsider
    const pubMp = multipartPayload(
      { title: '全员手册', visibility: 'public' },
      { filename: 'handbook.txt', contentType: 'text/plain', content: 'public handbook' }
    );
    const pubDoc = (await pm.raw('POST', '/documents', pubMp.payload, { 'content-type': pubMp.contentType })).json().data;
    assert.equal((await outsider.raw('GET', '/documents/' + pubDoc.id + '/download')).statusCode, 200);

    // Revoke dev from projA temporarily? Add a temp member to projA, verify download, then remove -> 404
    const tempMember = await admin('POST', '/team/members', { name: '临时成员', username: 'tmp1', roleCode: 'member', password: pwd });
    const tmpClient = makeClient();
    await signIn(tmpClient, 'tmp1');
    await pm('POST', '/projects/' + projA.id + '/members', { memberId: tempMember.id });
    assert.equal((await tmpClient.raw('GET', '/documents/' + doc.id + '/download')).statusCode, 200);
    await pm('DELETE', '/projects/' + projA.id + '/members/' + tempMember.id);
    assert.equal((await tmpClient.raw('GET', '/documents/' + doc.id + '/download')).statusCode, 404);
  });

  await t.test('PRD、知识库收藏推荐、公告评论已读、工作评价与全局搜索权限隔离', async () => {
    // PRD
    const prd = await pm('POST', '/prds', {
      projectId: projA.id, requirementId: reqA.id,
      title: '单点登录 PRD', content: '# 目标\n实现同源会话', versionLabel: 'v1.0'
    });
    assert.equal(prd.requirementId, reqA.id);
    await outsider('GET', '/prds/' + prd.id, undefined, 404);
    await pm('POST', '/prds', { projectId: projB.id, requirementId: reqA.id, title: '跨项目' }, 404);

    // Knowledge: project-scoped + favorite + recommend
    const kb = await pm('POST', '/knowledge', {
      title: 'PostgreSQL 迁移规范', category: 'engineering', content: '永远使用增量迁移',
      tags: ['pg', '规范'], visibility: 'project', projectId: projA.id
    });
    await dev('POST', '/knowledge/' + kb.id + '/favorite', {});
    await dev('POST', '/knowledge/' + kb.id + '/favorite', {}); // idempotent
    assert.equal((await dev('GET', '/knowledge?favorite=1')).length, 1);

    // Recommend to outsider (no access to projA) rejected with 403
    await pm('POST', '/knowledge/' + kb.id + '/recommend', { recipientId: outUser.id, note: '看看' }, 403);
    // Recommend to dev succeeds & creates notification
    await pm('POST', '/knowledge/' + kb.id + '/recommend', { recipientId: devUser.id, note: '重点阅读' });
    const recs = await dev('GET', '/knowledge/recommendations');
    assert.equal(recs.length, 1);
    assert.equal(recs[0].articleId, kb.id);

    // Announcement: project-scoped + read receipt + comments
    const ann = await pm('POST', '/announcements', {
      title: '核心平台发版公告', content: '本周五 18:00 发版', scope: 'project', projectId: projA.id, pinned: true
    });
    await outsider('GET', '/announcements/' + ann.id, undefined, 404);
    await dev('POST', '/announcements/' + ann.id + '/read', {});
    await dev('POST', '/announcements/' + ann.id + '/read', {}); // idempotent
    const comment = await dev('POST', '/announcements/' + ann.id + '/comments', { content: '收到，准备就绪' });
    const annDetail = await dev('GET', '/announcements/' + ann.id);
    assert.equal(annDetail.read, true);
    assert.equal(annDetail.comments.length, 1);
    await outsider('DELETE', '/announcements/comments/' + comment.id, undefined, 404);
    await dev('DELETE', '/announcements/comments/' + comment.id);

    // Evaluation
    await pm('POST', '/evaluations', { targetType: 'member', memberId: pmUser.id, score: 5, comment: '自评' }, 400);
    const ev = await pm('POST', '/evaluations', {
      targetType: 'weekly_report', targetId: reportA.id, score: 5, period: '2026-W50', comment: '交付质量高'
    });
    assert.equal(ev.memberId, devUser.id);
    const devEvals = await dev('GET', '/evaluations/mine');
    assert.equal(devEvals.length, 1);
    assert.equal(devEvals[0].score, 5);

    // Global Search across M3 modules + isolation
    assert.ok((await dev('GET', '/search?q=' + encodeURIComponent('单点登录'))).results.some(r => r.type === 'requirement'));
    assert.ok((await dev('GET', '/search?q=' + encodeURIComponent('架构设计书'))).results.some(r => r.type === 'document'));
    assert.ok((await dev('GET', '/search?q=' + encodeURIComponent('迁移规范'))).results.some(r => r.type === 'knowledge'));
    assert.ok((await dev('GET', '/search?q=' + encodeURIComponent('发版公告'))).results.some(r => r.type === 'announcement'));
    assert.equal((await outsider('GET', '/search?q=' + encodeURIComponent('单点登录'))).total, 0);
    assert.equal((await outsider('GET', '/search?q=' + encodeURIComponent('架构设计书'))).total, 0);
    assert.equal((await outsider('GET', '/search?q=' + encodeURIComponent('迁移规范'))).total, 0);
    assert.equal((await outsider('GET', '/search?q=' + encodeURIComponent('发版公告'))).total, 0);

    // Archive removes from search & lists
    await pm('DELETE', '/announcements/' + ann.id);
    assert.equal((await dev('GET', '/search?q=' + encodeURIComponent('发版公告'))).total, 0);
    await pm('DELETE', '/knowledge/' + kb.id);
    assert.deepEqual(await dev('GET', '/knowledge/recommendations'), []);
  });

  await t.test('重启应用后所有 M3 数据与附件持久化正常', async () => {
    await app.close();
    app = await createApp(pg.pool, false, { uploadDir });
    const reqList = await dev('GET', '/requirements');
    assert.equal(reqList.length, 1);
    const dl = await dev.raw('GET', '/documents/' + docProjectId + '/download');
    assert.equal(dl.statusCode, 200);
    const dash = await dev('GET', '/reports/dashboard');
    assert.equal(typeof dash.unreadNotifications, 'number');
    assert.equal(typeof dash.pendingApprovals, 'number');
  });
});
