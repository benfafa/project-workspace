import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, dateOf, fail, idOf, minutesOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, accessArgs, activeMembers, canSeeProject, canSeeTask,
  checkVersion, option, readId, text
} from './project-utils.js';
import { sendNotification } from './notifications.js';

const entryStatuses = ['draft', 'submitted', 'approved', 'rejected'] as const;
const approvalStatuses = ['pending', 'approved', 'rejected'] as const;

function addDays(isoDate: string, delta: number): string {
  const d = new Date(isoDate + 'T12:00:00Z');
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
}

async function resolveApprover(db: PoolClient, actor: Actor, requestedId: string | null, projectId: string | null): Promise<string> {
  let approverId = requestedId;
  if (!approverId && projectId) {
    const { rows: [proj] } = await db.query<{ manager_id: string }>(
      'SELECT manager_id FROM projects WHERE id=$1 AND archived_at IS NULL',
      [projectId]
    );
    if (proj && proj.manager_id !== actor.memberId) approverId = proj.manager_id;
  }
  if (!approverId) fail(400, '请指定另一位审批人');
  if (approverId === actor.memberId) fail(400, '审批人不能是本人');
  await activeMembers(db, [approverId]);
  const allowed = await db.query(
    `SELECT 1 FROM accounts a
     JOIN account_roles ar ON ar.account_id = a.id
     JOIN role_permissions rp ON rp.role_code = ar.role_code
     WHERE a.member_id = $1 AND a.enabled
       AND rp.permission_key IN ('approval:approve', 'timesheet:approve')
     LIMIT 1`,
    [approverId]
  );
  if (!allowed.rowCount) fail(400, '所选成员没有审批权限');
  return approverId;
}

export async function listApprovers(db: DB, actor: Actor) {
  const res = await db.query(
    `SELECT DISTINCT m.id, m.name, m.job_title AS "jobTitle", r.name AS "roleName"
     FROM members m
     JOIN accounts a ON a.member_id = m.id AND a.enabled
     JOIN account_roles ar ON ar.account_id = a.id
     JOIN roles r ON r.code = ar.role_code
     JOIN role_permissions rp ON rp.role_code = r.code
     WHERE m.status = 'active' AND m.id <> $1
       AND rp.permission_key IN ('approval:approve', 'timesheet:approve')
     ORDER BY m.name, m.id`,
    [actor.memberId]
  );
  return res.rows;
}

export async function listWeeklyReports(
  db: DB,
  actor: Actor,
  opts: { mine?: boolean; from?: string; to?: string; id?: string } = {}
) {
  requireAction(actor, 'report:view');
  const from = opts.from ? dateOf(opts.from) : null;
  const to = opts.to ? dateOf(opts.to) : null;
  const id = opts.id ? idOf(opts.id) : null;
  const res = await db.query(
    `SELECT w.id, w.member_id AS "memberId", m.name AS "memberName", m.department_id AS "departmentId",
            w.week_start AS "weekStart", w.week_end AS "weekEnd", w.summary, w.next_plan AS "nextPlan",
            w.risks, w.status, w.approver_id AS "approverId", COALESCE(ap.name, '') AS "approverName",
            w.submitted_at AS "submittedAt", w.reviewed_at AS "reviewedAt", w.review_comment AS "reviewComment",
            w.version, w.created_at AS "createdAt", w.updated_at AS "updatedAt",
            COALESCE((
              SELECT sum(e.minutes) FROM time_entries e
              WHERE e.member_id = w.member_id AND e.work_date BETWEEN w.week_start AND w.week_end AND e.status <> 'rejected'
            ), 0) / 60.0::float8 AS "loggedHours"
     FROM weekly_reports w
     JOIN members m ON m.id = w.member_id
     LEFT JOIN members ap ON ap.id = w.approver_id
     WHERE (
       w.member_id = $1 OR w.approver_id = $1 OR (
         NOT $4::boolean AND (
           $2::text = 'all'
           OR ($2 = 'department' AND m.department_id = $3::uuid)
           OR ($2 = 'project' AND EXISTS (
             SELECT 1 FROM project_members pm JOIN projects p ON p.id = pm.project_id
             WHERE pm.member_id = w.member_id AND p.manager_id = $1 AND p.archived_at IS NULL
           ))
         )
       )
     )
       AND ($5::date IS NULL OR w.week_end >= $5)
       AND ($6::date IS NULL OR w.week_start <= $6)
       AND ($7::uuid IS NULL OR w.id = $7)
     ORDER BY w.week_start DESC, w.updated_at DESC`,
    [actor.memberId, actor.scope, actor.departmentId, opts.mine === true, from, to, id]
  );
  return res.rows.map(r => ({
    ...r,
    loggedHours: Number(r.loggedHours),
    canEdit: r.memberId === actor.memberId && ['draft', 'rejected'].includes(r.status) && actor.actions.includes('report:create'),
    canSubmit: r.memberId === actor.memberId && ['draft', 'rejected'].includes(r.status) && actor.actions.includes('report:create')
  }));
}

export async function countPendingApprovals(db: DB, memberId: string): Promise<number> {
  const { rows: [row] } = await db.query<{ count: number }>(
    `SELECT count(*)::int AS count FROM approvals WHERE approver_id=$1 AND status='pending'`,
    [memberId]
  );
  return row?.count ?? 0;
}

export async function registerWorklogs(app: FastifyInstance, pool: Pool) {
  // ---- Approvers candidate list ----
  app.get('/api/v1/approvals/approvers', async req => {
    return ok(await listApprovers(pool, req.actor));
  });

  // ---- Timesheet ----
  async function queryTimesheet(db: DB, actor: Actor, q: Record<string, string | undefined>, mineOnly: boolean) {
    if (!actor.actions.includes('timesheet:view') && !actor.actions.includes('timesheet:edit')) {
      fail(403, '没有查看工时的权限');
    }
    const from = q.from ? dateOf(q.from) : null;
    const to = q.to ? dateOf(q.to) : null;
    const status = q.status ? option(q.status, entryStatuses) : null;
    const res = await db.query(
      `SELECT e.id, e.task_id AS "taskId", e.affair_id AS "affairId", e.source_affair_id AS "sourceAffairId",
              e.member_id AS "memberId", m.name AS "memberName", e.work_date AS "workDate",
              e.minutes, e.minutes / 60.0::float8 AS hours, e.description, e.status,
              e.approver_id AS "approverId", COALESCE(ap.name, '') AS "approverName",
              e.submitted_at AS "submittedAt", e.reviewed_at AS "reviewedAt", e.review_comment AS "reviewComment",
              e.version, e.created_at AS "createdAt", e.updated_at AS "updatedAt",
              COALESCE(t.title, a.title, '') AS "targetTitle",
              CASE WHEN e.task_id IS NOT NULL THEN 'task' ELSE 'affair' END AS "targetType",
              t.project_id AS "projectId", COALESCE(p.name, '') AS "projectName"
       FROM time_entries e
       JOIN members m ON m.id = e.member_id
       LEFT JOIN members ap ON ap.id = e.approver_id
       LEFT JOIN tasks t ON t.id = e.task_id
       LEFT JOIN projects p ON p.id = t.project_id
       LEFT JOIN affairs a ON a.id = e.affair_id
       WHERE (
         e.member_id = $1 OR e.approver_id = $1 OR (
           NOT $4::boolean AND (
             $2::text = 'all'
             OR ($2 = 'department' AND m.department_id = $3::uuid)
             OR ($2 = 'project' AND p.id IS NOT NULL AND p.manager_id = $1 AND p.archived_at IS NULL)
           )
         )
       )
         AND ($5::date IS NULL OR e.work_date >= $5)
         AND ($6::date IS NULL OR e.work_date <= $6)
         AND ($7::text IS NULL OR e.status = $7)
       ORDER BY e.work_date DESC, e.created_at DESC`,
      [actor.memberId, actor.scope, actor.departmentId, mineOnly, from, to, status]
    );
    return res.rows.map(r => ({
      ...r,
      hours: Number(r.hours),
      canEdit: r.memberId === actor.memberId && ['draft', 'rejected'].includes(r.status) && actor.actions.includes('timesheet:edit'),
      canSubmit: r.memberId === actor.memberId && ['draft', 'rejected'].includes(r.status) && actor.actions.includes('timesheet:edit')
    }));
  }

  app.get('/api/v1/timesheet/mine', async req => ok(await queryTimesheet(pool, req.actor, req.query as Record<string, string | undefined>, true)));
  app.get('/api/v1/timesheet', async req => ok(await queryTimesheet(pool, req.actor, req.query as Record<string, string | undefined>, false)));

  app.post('/api/v1/timesheet', async req => ok(await tx(pool,db=>draftHours(db,req.actor,asObject(req.body)))));

  const updateTimesheet = async (req: { actor: Actor; params: unknown; body: unknown }) => {
    requireAction(req.actor, 'timesheet:edit');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    return ok(await tx(pool, async db => {
      const { rows: [prev] } = await db.query('SELECT * FROM time_entries WHERE id=$1 FOR UPDATE', [id]);
      if (!prev) fail(404, '工时记录不存在');
      if (prev.member_id !== req.actor.memberId) fail(403, '只能修改本人登记的工时');
      if (!['draft', 'rejected'].includes(prev.status)) fail(409, '已提交或已通过的工时已锁定，不可修改');
      checkVersion(input, prev);
      const minutes = input.hours !== undefined ? minutesOf(input.hours, 24) : prev.minutes;
      if (minutes < 1) fail(400, '工时至少为 1 分钟');
      const workDate = input.workDate ?? input.date ? dateOf(input.workDate ?? input.date) : prev.work_date;
      const description = input.description !== undefined ? text(input.description, '工时说明', 1000, false) : prev.description;
      const { rows: [updated] } = await db.query(
        `UPDATE time_entries
         SET work_date=$1, minutes=$2, description=$3, status='draft', updated_at=now(), version=version+1
         WHERE id=$4
         RETURNING id, task_id AS "taskId", affair_id AS "affairId", work_date AS "workDate",
                   minutes, minutes/60.0::float8 AS hours, description, status, version`,
        [workDate, minutes, description, id]
      );
      await audit(db, req.actor, 'timesheet.update', id, { minutes, workDate });
      return { ...updated, hours: Number(updated.hours) };
    }));
  };
  app.put('/api/v1/timesheet/:id', updateTimesheet);
  app.patch('/api/v1/timesheet/:id', updateTimesheet);

  app.delete('/api/v1/timesheet/:id', async req => {
    requireAction(req.actor, 'timesheet:edit');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const { rows: [prev] } = await db.query('SELECT * FROM time_entries WHERE id=$1 FOR UPDATE', [id]);
      if (!prev) fail(404, '工时记录不存在');
      if (prev.member_id !== req.actor.memberId) fail(403, '只能删除本人登记的工时');
      if (!['draft', 'rejected'].includes(prev.status)) fail(409, '已提交或已通过的工时已锁定，不可删除');
      await db.query('DELETE FROM time_entries WHERE id=$1', [id]);
      await audit(db, req.actor, 'timesheet.delete', id);
      return { id };
    }));
  });

  app.post('/api/v1/timesheet/:id/submit', async req => {
    requireAction(req.actor, 'timesheet:edit');
    const id = idOf((req.params as Body).id);
    const input = req.body && typeof req.body === 'object' ? asObject(req.body) : {};
    return ok(await tx(pool, async db => {
      const { rows: [entry] } = await db.query(
        `SELECT e.*, t.title AS task_title, t.project_id, a.title AS affair_title
         FROM time_entries e
         LEFT JOIN tasks t ON t.id = e.task_id
         LEFT JOIN affairs a ON a.id = e.affair_id
         WHERE e.id=$1 FOR UPDATE OF e`,
        [id]
      );
      if (!entry) fail(404, '工时记录不存在');
      if (entry.member_id !== req.actor.memberId) fail(403, '只能提交本人登记的工时');
      if (!['draft', 'rejected'].includes(entry.status)) fail(409, '该工时已提交或已审批，不能重复提交');
      if (input.version !== undefined) checkVersion(input, entry);

      const approverId = await resolveApprover(db, req.actor, readId(input.approverId), entry.project_id ?? null);
      const targetName = entry.task_title || entry.affair_title || '工时记录';
      const hoursLabel = Math.round((entry.minutes / 60) * 100) / 100;

      const { rows: [updated] } = await db.query(
        `UPDATE time_entries
         SET status='submitted', submitted_at=now(), approver_id=$1, review_comment='', updated_at=now(), version=version+1
         WHERE id=$2
         RETURNING id, status, version, approver_id AS "approverId", submitted_at AS "submittedAt"`,
        [approverId, id]
      );
      const { rows: [approval] } = await db.query(
        `INSERT INTO approvals(type, target_id, project_id, title, summary, applicant_id, approver_id, status)
         VALUES ('timesheet', $1, $2, $3, $4, $5, $6, 'pending')
         RETURNING id`,
        [
          id,
          entry.project_id ?? null,
          `工时审批：${targetName}（${hoursLabel}h）`,
          `${req.actor.name} 提交了 ${entry.work_date} 的工时 ${hoursLabel} 小时${entry.description ? '：' + entry.description : ''}`,
          req.actor.memberId,
          approverId
        ]
      );
      await sendNotification(db, {
        recipientId: approverId,
        senderId: req.actor.memberId,
        category: 'approval',
        title: `待审批工时：${req.actor.name}（${hoursLabel}h）`,
        content: `${targetName} · ${entry.work_date}`,
        route: '#/approvals?tab=pending',
        targetType: 'approval',
        targetId: approval.id
      });
      await audit(db, req.actor, 'timesheet.submit', id, { approverId, approvalId: approval.id });
      return { ...updated, approvalId: approval.id };
    }));
  });

  // ---- Approvals ----
  app.get('/api/v1/approvals', async req => {
    requireAction(req.actor, 'approval:view');
    const q = req.query as Record<string, string | undefined>;
    const tab = option(q.tab || 'all', ['pending', 'handled', 'mine', 'all'] as const);
    const status = q.status ? option(q.status, approvalStatuses) : null;
    const type = q.type ? option(q.type, ['timesheet', 'weekly_report', 'requirement', 'general'] as const) : null;

    const res = await pool.query(
      `SELECT ap.id, ap.type, ap.target_id AS "targetId", ap.project_id AS "projectId",
              COALESCE(p.name, '') AS "projectName", ap.title, ap.summary,
              ap.applicant_id AS "applicantId", ma.name AS "applicantName",
              ap.approver_id AS "approverId", mp.name AS "approverName",
              ap.status, ap.decision_comment AS "decisionComment",
              ap.decided_by AS "decidedBy", COALESCE(md.name, '') AS "decidedByName",
              ap.decided_at AS "decidedAt", ap.version,
              ap.created_at AS "createdAt", ap.updated_at AS "updatedAt"
       FROM approvals ap
       JOIN members ma ON ma.id = ap.applicant_id
       JOIN members mp ON mp.id = ap.approver_id
       LEFT JOIN members md ON md.id = ap.decided_by
       LEFT JOIN projects p ON p.id = ap.project_id
       WHERE (
         ($3::text = 'pending' AND ap.approver_id = $1 AND ap.status = 'pending')
         OR ($3 = 'handled' AND ap.approver_id = $1 AND ap.status <> 'pending')
         OR ($3 = 'mine' AND ap.applicant_id = $1)
         OR ($3 = 'all' AND (ap.applicant_id = $1 OR ap.approver_id = $1 OR $2::text = 'all'))
       )
         AND ($4::text IS NULL OR ap.status = $4)
         AND ($5::text IS NULL OR ap.type = $5)
       ORDER BY CASE WHEN ap.status = 'pending' THEN 0 ELSE 1 END, ap.created_at DESC`,
      [req.actor.memberId, req.actor.scope, tab, status, type]
    );
    const canApproveAny = req.actor.actions.includes('approval:approve');
    const canApproveTimesheet = req.actor.actions.includes('timesheet:approve');
    return ok(res.rows.map(r => ({
      ...r,
      canApprove: r.status === 'pending' &&
        r.applicantId !== req.actor.memberId &&
        (r.approverId === req.actor.memberId || req.actor.scope === 'all') &&
        (canApproveAny || (r.type === 'timesheet' && canApproveTimesheet))
    })));
  });

  app.post('/api/v1/approvals', async req => {
    requireAction(req.actor, 'approval:view');
    const input = asObject(req.body);
    const title = text(input.title, '申请标题', 300);
    const summary = text(input.summary ?? '', '申请说明', 2000, false);
    const approverId = idOf(input.approverId, '审批人ID');
    const projectId = readId(input.projectId);
    return ok(await tx(pool, async db => {
      const checkedApprover = await resolveApprover(db, req.actor, approverId, projectId);
      const { rows: [row] } = await db.query(
        `INSERT INTO approvals(type, target_id, project_id, title, summary, applicant_id, approver_id, status)
         VALUES ('general', gen_random_uuid(), $1, $2, $3, $4, $5, 'pending')
         RETURNING id, type, title, summary, status, approver_id AS "approverId", version, created_at AS "createdAt"`,
        [projectId, title, summary, req.actor.memberId, checkedApprover]
      );
      await sendNotification(db, {
        recipientId: checkedApprover,
        senderId: req.actor.memberId,
        category: 'approval',
        title: `新审批申请：${title}`,
        content: summary || `${req.actor.name} 发起了审批申请`,
        route: '#/approvals?tab=pending',
        targetType: 'approval',
        targetId: row.id
      });
      await audit(db, req.actor, 'approval.create', row.id, { approverId: checkedApprover, title });
      return row;
    }));
  });

  async function decideApproval(pool: Pool, actor: Actor, id: string, decision: 'approved' | 'rejected', input: Body) {
    const comment = text(input.comment ?? '', '审批意见', 2000, false);
    return tx(pool, async db => {
      const { rows: [ap] } = await db.query('SELECT * FROM approvals WHERE id=$1 FOR UPDATE', [id]);
      if (!ap) fail(404, '审批单不存在');
      if (ap.applicant_id === actor.memberId) fail(403, '不能审批本人发起的申请');
      const hasPerm = actor.actions.includes('approval:approve') ||
        (ap.type === 'timesheet' && actor.actions.includes('timesheet:approve'));
      if (!hasPerm) fail(403, '没有审批权限');
      if (ap.approver_id !== actor.memberId && actor.scope !== 'all') {
        fail(403, '请由指定的审批人处理此申请');
      }
      if (ap.status !== 'pending') fail(409, '该审批单已处理，不能重复操作');
      if (input.version !== undefined) checkVersion(input, ap);

      const { rows: [updated] } = await db.query(
        `UPDATE approvals
         SET status=$1, decision_comment=$2, decided_by=$3, decided_at=now(), updated_at=now(), version=version+1
         WHERE id=$4
         RETURNING id, type, target_id AS "targetId", status, decision_comment AS "decisionComment",
                   decided_by AS "decidedBy", decided_at AS "decidedAt", version`,
        [decision, comment, actor.memberId, id]
      );

      if (ap.type === 'timesheet') {
        await db.query(
          `UPDATE time_entries
           SET status=$1, reviewed_at=now(), review_comment=$2, updated_at=now(), version=version+1
           WHERE id=$3`,
          [decision, comment, ap.target_id]
        );
      } else if (ap.type === 'weekly_report') {
        await db.query(
          `UPDATE weekly_reports
           SET status=$1, reviewed_at=now(), review_comment=$2, updated_at=now(), version=version+1
           WHERE id=$3`,
          [decision, comment, ap.target_id]
        );
      }

      await sendNotification(db, {
        recipientId: ap.applicant_id,
        senderId: actor.memberId,
        category: 'approval',
        title: `审批${decision === 'approved' ? '已通过' : '已驳回'}：${ap.title}`,
        content: comment || `${actor.name} 已${decision === 'approved' ? '同意' : '驳回'}你的申请`,
        route: '#/approvals?tab=mine',
        targetType: 'approval',
        targetId: id
      });
      await audit(db, actor, 'approval.' + decision, id, { type: ap.type, targetId: ap.target_id, comment });
      return updated;
    });
  }

  app.post('/api/v1/approvals/:id/approve', async req =>
    ok(await decideApproval(pool, req.actor, idOf((req.params as Body).id), 'approved',
      req.body && typeof req.body === 'object' ? asObject(req.body) : {}))
  );
  app.post('/api/v1/approvals/:id/reject', async req =>
    ok(await decideApproval(pool, req.actor, idOf((req.params as Body).id), 'rejected',
      req.body && typeof req.body === 'object' ? asObject(req.body) : {}))
  );

  // ---- Weekly Reports ----
  app.get('/api/v1/member-weekly-reports/mine', async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listWeeklyReports(pool, req.actor, { mine: true, from: q.from, to: q.to }));
  });
  app.get('/api/v1/member-weekly-reports', async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listWeeklyReports(pool, req.actor, { mine: q.scope === 'mine', from: q.from, to: q.to }));
  });

  app.post('/api/v1/member-weekly-reports',async req=>ok(await tx(pool,db=>draftWeekly(db,req.actor,asObject(req.body)))));

  const updateWeeklyReport = async (req: { actor: Actor; params: unknown; body: unknown }) => {
    requireAction(req.actor, 'report:create');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    return ok(await tx(pool, async db => {
      const { rows: [prev] } = await db.query('SELECT * FROM weekly_reports WHERE id=$1 FOR UPDATE', [id]);
      if (!prev) fail(404, '周报不存在');
      if (prev.member_id !== req.actor.memberId) fail(403, '只能编辑本人周报');
      if (!['draft', 'rejected'].includes(prev.status)) fail(409, '已提交的周报已锁定，不可编辑');
      checkVersion(input, prev);
      const summary = input.summary !== undefined ? text(input.summary, '本周总结', 20000, false) : prev.summary;
      const nextPlan = input.nextPlan !== undefined ? text(input.nextPlan, '下周计划', 10000, false) : prev.next_plan;
      const risks = input.risks !== undefined ? text(input.risks, '风险与阻碍', 10000, false) : prev.risks;
      await db.query(
        `UPDATE weekly_reports
         SET summary=$1, next_plan=$2, risks=$3, status='draft', updated_at=now(), version=version+1
         WHERE id=$4`,
        [summary, nextPlan, risks, id]
      );
      await audit(db, req.actor, 'weekly_report.update', id);
      return (await listWeeklyReports(db, req.actor, { mine: true, id }))[0];
    }));
  };
  app.put('/api/v1/member-weekly-reports/:id', updateWeeklyReport);
  app.patch('/api/v1/member-weekly-reports/:id', updateWeeklyReport);

  app.post('/api/v1/member-weekly-reports/:id/submit', async req => {
    requireAction(req.actor, 'report:create');
    const id = idOf((req.params as Body).id);
    const input = req.body && typeof req.body === 'object' ? asObject(req.body) : {};
    return ok(await tx(pool, async db => {
      const { rows: [prev] } = await db.query('SELECT * FROM weekly_reports WHERE id=$1 FOR UPDATE', [id]);
      if (!prev) fail(404, '周报不存在');
      if (prev.member_id !== req.actor.memberId) fail(403, '只能提交本人周报');
      if (!['draft', 'rejected'].includes(prev.status)) fail(409, '该周报已提交，不能重复提交');
      if (input.version !== undefined) checkVersion(input, prev);
      if (!prev.summary?.trim()) fail(400, '提交前请填写本周工作总结');

      const requestedApprover = readId(input.approverId);
      const approverId = requestedApprover ? await resolveApprover(db, req.actor, requestedApprover, null) : null;

      await db.query(
        `UPDATE weekly_reports
         SET status='submitted', approver_id=$1, submitted_at=now(), review_comment='', updated_at=now(), version=version+1
         WHERE id=$2`,
        [approverId, id]
      );
      let approvalId: string | null = null;
      if (approverId) {
        const { rows: [ap] } = await db.query<{ id: string }>(
          `INSERT INTO approvals(type, target_id, title, summary, applicant_id, approver_id, status)
           VALUES ('weekly_report', $1, $2, $3, $4, $5, 'pending')
           RETURNING id`,
          [
            id,
            `周报审批：${req.actor.name}（${prev.week_start} ~ ${prev.week_end}）`,
            prev.summary.slice(0, 500),
            req.actor.memberId,
            approverId
          ]
        );
        approvalId = ap.id;
        await sendNotification(db, {
          recipientId: approverId,
          senderId: req.actor.memberId,
          category: 'report',
          title: `待审阅周报：${req.actor.name}（${prev.week_start}）`,
          content: prev.summary.slice(0, 200),
          route: '#/approvals?tab=pending',
          targetType: 'weekly_report',
          targetId: id
        });
      }
      await audit(db, req.actor, 'weekly_report.submit', id, { approverId, approvalId });
      const report = (await listWeeklyReports(db, req.actor, { mine: true, id }))[0];
      return { ...report, approvalId };
    }));
  });
}

export async function draftHours(db:PoolClient,actor:Actor,input:Body){
    requireAction(actor, 'timesheet:edit');
    const taskId = readId(input.taskId);
    const affairId = readId(input.affairId);
    if ((taskId && affairId) || (!taskId && !affairId)) fail(400, '请选择关联的任务或事务（二选一）');
    const minutes = minutesOf(input.hours, 24);
    if (minutes < 1) fail(400, '工时至少为 1 分钟');
    const workDate = input.workDate || input.date ? dateOf(input.workDate ?? input.date) : null;
    const description = text(input.description ?? '', '工时说明', 1000, false);


      if (taskId) {
        const found = await db.query(
          `SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id
           WHERE t.id=$4 AND ${canSeeProject} AND ${canSeeTask}`,
          [...accessArgs(actor), taskId]
        );
        if (!found.rowCount) fail(404, '关联任务不存在或无权访问');
      } else if (affairId) {
        const found = await db.query(
          `SELECT a.status, a.assignee_id FROM affairs a
           WHERE a.id=$1 AND (a.assignee_id=$2 OR EXISTS (
             SELECT 1 FROM affair_participants ap WHERE ap.affair_id=a.id AND ap.member_id=$2
           ))`,
          [affairId, actor.memberId]
        );
        if (!found.rowCount) fail(404, '关联事务不存在或无权登记工时');
        if (found.rows[0].status === 'done') fail(409, '已完成的事务不能登记工时');
      }
      const { rows: [row] } = await db.query(
        `INSERT INTO time_entries(task_id, affair_id, member_id, work_date, minutes, description, status)
         VALUES ($1,$2,$3,COALESCE($4::date,current_date),$5,$6,'draft')
         RETURNING id, task_id AS "taskId", affair_id AS "affairId", work_date AS "workDate",
                   minutes, minutes/60.0::float8 AS hours, description, status, version`,
        [taskId, affairId, actor.memberId, workDate, minutes, description]
      );
      await audit(db, actor, 'timesheet.create', row.id, { taskId, affairId, minutes });
      return { ...row, hours: Number(row.hours) };
}

export async function draftWeekly(db:PoolClient,actor:Actor,input:Body){
    requireAction(actor, 'report:create');
    const weekStart = dateOf(input.weekStart);
    const weekEnd = input.weekEnd ? dateOf(input.weekEnd) : addDays(weekStart, 6);
    if (weekEnd < weekStart) fail(400, '结束日期不能早于开始日期');
    const summary = text(input.summary ?? '', '本周总结', 20000, false);
    const nextPlan = text(input.nextPlan ?? '', '下周计划', 10000, false);
    const risks = text(input.risks ?? '', '风险与阻碍', 10000, false);


      const { rows: [created] } = await db.query<{ id: string }>(
        `INSERT INTO weekly_reports(member_id, week_start, week_end, summary, next_plan, risks, status)
         VALUES ($1,$2,$3,$4,$5,$6,'draft')
         RETURNING id`,
        [actor.memberId, weekStart, weekEnd, summary, nextPlan, risks]
      );
      await audit(db, actor, 'weekly_report.create', created.id, { weekStart, weekEnd });
      return (await listWeeklyReports(db, actor, { mine: true, id: created.id }))[0];
}
