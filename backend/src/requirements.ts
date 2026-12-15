import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, accessArgs, activeMembers, canManage, canSeeProject, canSeeTask,
  checkVersion, fields, getProject, idsOf, option, priorities, readId, text
} from './project-utils.js';
import { sendNotification } from './notifications.js';

export const requirementStatuses = [
  'draft', 'reviewing', 'approved', 'rejected', 'implementing', 'completed', 'closed'
] as const;
export type RequirementStatus = typeof requirementStatuses[number];

const transitions: Record<RequirementStatus, readonly RequirementStatus[]> = {
  draft: ['reviewing', 'closed'],
  reviewing: ['approved', 'rejected', 'draft'],
  approved: ['implementing', 'closed'],
  rejected: ['draft', 'reviewing', 'closed'],
  implementing: ['completed', 'closed'],
  completed: ['closed'],
  closed: []
};

export interface RequirementRow {
  id: string;
  projectId: string;
  projectName: string;
  managerId: string;
  code: string;
  title: string;
  description: string;
  priority: string;
  status: RequirementStatus;
  proposerId: string;
  proposerName: string;
  assigneeId: string | null;
  assigneeName: string;
  reviewerId: string | null;
  reviewerName: string;
  reviewComment: string;
  reviewedAt: Date | null;
  customFields: Body;
  taskIds: string[];
  taskCount: number;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  canEdit: boolean;
  canReview: boolean;
}

export async function listRequirements(
  db: DB,
  actor: Actor,
  filter: { projectId?: string; status?: string; id?: string } = {}
): Promise<RequirementRow[]> {
  requireAction(actor, 'project:view');
  requireAction(actor, 'requirement:view');
  const projectId = filter.projectId ? idOf(filter.projectId) : null;
  const status = filter.status ? option(filter.status, requirementStatuses) : null;
  const id = filter.id ? idOf(filter.id) : null;

  const result = await db.query<RequirementRow>(
    `SELECT r.id, r.project_id AS "projectId", p.name AS "projectName", p.manager_id AS "managerId",
            r.code, r.title, r.description, r.priority, r.status,
            r.proposer_id AS "proposerId", mp.name AS "proposerName",
            r.assignee_id AS "assigneeId", COALESCE(ma.name, '') AS "assigneeName",
            r.reviewer_id AS "reviewerId", COALESCE(mr.name, '') AS "reviewerName",
            r.review_comment AS "reviewComment", r.reviewed_at AS "reviewedAt",
            r.custom_fields AS "customFields", r.version,
            r.created_at AS "createdAt", r.updated_at AS "updatedAt",
            ARRAY(
              SELECT rt.task_id FROM requirement_tasks rt
              JOIN tasks t ON t.id = rt.task_id
              WHERE rt.requirement_id = r.id AND ${canSeeTask}
              ORDER BY rt.created_at, rt.task_id
            ) AS "taskIds"
     FROM requirements r
     JOIN projects p ON p.id = r.project_id
     JOIN members mp ON mp.id = r.proposer_id
     LEFT JOIN members ma ON ma.id = r.assignee_id
     LEFT JOIN members mr ON mr.id = r.reviewer_id
     WHERE r.archived_at IS NULL AND ${canSeeProject}
       AND ($4::uuid IS NULL OR r.project_id = $4)
       AND ($5::text IS NULL OR r.status = $5)
       AND ($6::uuid IS NULL OR r.id = $6)
     ORDER BY r.updated_at DESC, r.id DESC`,
    [...accessArgs(actor), projectId, status, id]
  );

  return result.rows.map(row => ({
    ...row,
    taskCount: row.taskIds.length,
    canEdit: actor.actions.includes('requirement:edit') &&
      (row.proposerId === actor.memberId || row.assigneeId === actor.memberId || canManage(actor, row.managerId)),
    canReview: actor.actions.includes('requirement:review') &&
      (row.proposerId !== actor.memberId || actor.scope === 'all')
  }));
}

async function getRequirementDetail(db: DB, actor: Actor, id: string) {
  const row = (await listRequirements(db, actor, { id }))[0];
  if (!row) fail(404, '需求不存在或无权访问');
  const tasksRes = await db.query(
    `SELECT t.id, t.title, t.status, t.priority, t.progress, t.assignee_id AS "assigneeId",
            COALESCE(m.name, '') AS assignee
     FROM requirement_tasks rt
     JOIN tasks t ON t.id = rt.task_id
     LEFT JOIN members m ON m.id = t.assignee_id
     WHERE rt.requirement_id = $3 AND ${canSeeTask}
     ORDER BY rt.created_at, t.id`,
    [actor.memberId, actor.scope, id]
  );
  const reviewsRes = await db.query(
    `SELECT rr.id, rr.reviewer_id AS "reviewerId", m.name AS "reviewerName",
            rr.decision, rr.comment, rr.from_status AS "fromStatus", rr.to_status AS "toStatus",
            rr.created_at AS "createdAt"
     FROM requirement_reviews rr
     JOIN members m ON m.id = rr.reviewer_id
     WHERE rr.requirement_id = $1
     ORDER BY rr.created_at DESC`,
    [id]
  );
  return { ...row, tasks: tasksRes.rows, reviews: reviewsRes.rows };
}

async function validateSameProjectTasks(db: PoolClient, actor: Actor, projectId: string, taskIds: string[]) {
  if (!taskIds.length) return;
  const res = await db.query(
    `SELECT t.id FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE ${canSeeProject} AND ${canSeeTask} AND t.project_id = $4 AND t.id = ANY($5::uuid[])`,
    [...accessArgs(actor), projectId, taskIds]
  );
  if (res.rowCount !== taskIds.length) {
    fail(400, '关联任务必须是当前项目内可见且未归档的任务');
  }
}

async function lockRequirement(db: PoolClient, actor: Actor, id: string) {
  const row = (await listRequirements(db, actor, { id }))[0];
  if (!row) fail(404, '需求不存在或无权访问');
  const project = await getProject(db, actor, row.projectId, true);
  await db.query('SELECT id FROM requirements WHERE id=$1 FOR UPDATE', [id]);
  const fresh = (await listRequirements(db, actor, { id }))[0];
  if (!fresh) fail(404, '需求不存在或无权访问');
  return { project, req: fresh };
}

async function saveRequirement(db: PoolClient, actor: Actor, input: Body, id?: string) {
  requireAction(actor, id ? 'requirement:edit' : 'requirement:create');
  let project;
  let prev: RequirementRow | null = null;
  if (id) {
    const locked = await lockRequirement(db, actor, id);
    project = locked.project;
    prev = locked.req;
    if (!prev.canEdit) fail(403, '没有编辑此需求的权限');
    checkVersion(input, prev);
  } else {
    project = await getProject(db, actor, idOf(input.projectId, '项目ID'), true);
  }

  const title = text(input.title ?? prev?.title, '需求标题', 300);
  const description = text(input.description ?? prev?.description ?? '', '需求描述', 20000, false);
  const priority = option(input.priority ?? prev?.priority ?? 'medium', priorities);
  const assigneeId = input.assigneeId === undefined ? (prev?.assigneeId ?? null) : readId(input.assigneeId);
  const reviewerId = input.reviewerId === undefined ? (prev?.reviewerId ?? null) : readId(input.reviewerId);
  const memberIds = [assigneeId, reviewerId].filter(Boolean) as string[];
  if (memberIds.length) await activeMembers(db, memberIds, project.id);

  const customFields = await fields(db, 'requirement', input, prev?.customFields);
  const taskIds = input.taskIds !== undefined ? idsOf(input.taskIds) : null;
  if (taskIds) await validateSameProjectTasks(db, actor, project.id, taskIds);

  if (id) {
    const code = input.code !== undefined ? text(input.code, '需求编号', 64) : prev!.code;
    await db.query(
      `UPDATE requirements
       SET code=$1, title=$2, description=$3, priority=$4, assignee_id=$5, reviewer_id=$6,
           custom_fields=$7::jsonb, updated_at=now(), version=version+1
       WHERE id=$8`,
      [code, title, description, priority, assigneeId, reviewerId, JSON.stringify(customFields), id]
    );
    if (taskIds !== null) {
      if (actor.scope === 'self') {
        await db.query(
          `DELETE FROM requirement_tasks rt USING tasks t
           WHERE rt.requirement_id=$3 AND rt.task_id=t.id AND ${canSeeTask}`,
          [actor.memberId, actor.scope, id]
        );
      } else {
        await db.query('DELETE FROM requirement_tasks WHERE requirement_id=$1', [id]);
      }
      if (taskIds.length) {
        await db.query(
          `INSERT INTO requirement_tasks(project_id, requirement_id, task_id, created_by)
           SELECT $1, $2, unnest($3::uuid[]), $4 ON CONFLICT DO NOTHING`,
          [project.id, id, taskIds, actor.memberId]
        );
      }
    }
    await audit(db, actor, 'requirement.update', id, { projectId: project.id, title });
    return getRequirementDetail(db, actor, id);
  }

  let code = input.code ? text(input.code, '需求编号', 64) : '';
  if (!code) {
    const seq = (await db.query<{ n: string }>(`SELECT nextval('requirement_code_sequence') AS n`)).rows[0].n;
    code = 'REQ-' + seq.padStart(4, '0');
  }
  const { rows: [created] } = await db.query<{ id: string }>(
    `INSERT INTO requirements(project_id, code, title, description, priority, proposer_id, assignee_id, reviewer_id, custom_fields)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
     RETURNING id`,
    [project.id, code, title, description, priority, actor.memberId, assigneeId, reviewerId, JSON.stringify(customFields)]
  );
  if (taskIds?.length) {
    await db.query(
      `INSERT INTO requirement_tasks(project_id, requirement_id, task_id, created_by)
       SELECT $1, $2, unnest($3::uuid[]), $4 ON CONFLICT DO NOTHING`,
      [project.id, created.id, taskIds, actor.memberId]
    );
  }
  if (assigneeId && assigneeId !== actor.memberId) {
    await sendNotification(db, {
      recipientId: assigneeId,
      senderId: actor.memberId,
      category: 'requirement',
      title: `新需求指派：${title}`,
      content: `${actor.name} 在项目「${project.name}」中创建并指派了需求 ${code}`,
      route: '#/requirements?id=' + created.id,
      targetType: 'requirement',
      targetId: created.id
    });
  }
  await audit(db, actor, 'requirement.create', created.id, { projectId: project.id, code, title });
  return getRequirementDetail(db, actor, created.id);
}

async function changeStatus(db: PoolClient, actor: Actor, id: string, input: Body) {
  const { project, req } = await lockRequirement(db, actor, id);
  checkVersion(input, req);
  const nextStatus = option(input.status, requirementStatuses);
  if (nextStatus === req.status) return getRequirementDetail(db, actor, id);
  if (!transitions[req.status].includes(nextStatus)) {
    fail(409, `需求状态不能从 ${req.status} 直接变更为 ${nextStatus}`);
  }
  const comment = text(input.comment ?? '', '备注', 2000, false);

  if (nextStatus === 'approved' || nextStatus === 'rejected') {
    requireAction(actor, 'requirement:review');
    if (req.proposerId === actor.memberId && actor.scope !== 'all') {
      fail(403, '提出人不能自行评审通过或驳回自己的需求');
    }
    await db.query(
      `UPDATE requirements
       SET status=$1, reviewer_id=$2, review_comment=$3, reviewed_at=now(), updated_at=now(), version=version+1
       WHERE id=$4`,
      [nextStatus, actor.memberId, comment, id]
    );
    await db.query(
      `INSERT INTO requirement_reviews(requirement_id, reviewer_id, decision, comment, from_status, to_status)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [id, actor.memberId, nextStatus, comment, req.status, nextStatus]
    );
    await sendNotification(db, {
      recipientId: req.proposerId,
      senderId: actor.memberId,
      category: 'requirement',
      title: `需求评审${nextStatus === 'approved' ? '已通过' : '已驳回'}：${req.title}`,
      content: comment || `${actor.name} 完成了需求 ${req.code} 的评审`,
      route: '#/requirements?id=' + id,
      targetType: 'requirement',
      targetId: id
    });
  } else {
    if (!req.canEdit) fail(403, '没有变更此需求状态的权限');
    await db.query(
      `UPDATE requirements SET status=$1, updated_at=now(), version=version+1 WHERE id=$2`,
      [nextStatus, id]
    );
    if (nextStatus === 'reviewing') {
      const notifyTarget = req.reviewerId || project.manager_id;
      await sendNotification(db, {
        recipientId: notifyTarget,
        senderId: actor.memberId,
        category: 'requirement',
        title: `待评审需求：${req.title}`,
        content: `${actor.name} 提交了需求 ${req.code} 等待评审`,
        route: '#/requirements?id=' + id,
        targetType: 'requirement',
        targetId: id
      });
    }
  }
  await audit(db, actor, 'requirement.status', id, { from: req.status, to: nextStatus, comment });
  return getRequirementDetail(db, actor, id);
}

export async function registerRequirements(app: FastifyInstance, pool: Pool) {
  const prefix = '/api/v1/requirements';

  app.get(prefix, async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listRequirements(pool, req.actor, { projectId: q.projectId, status: q.status }));
  });

  app.get('/api/v1/projects/:id/requirements', async req => {
    const projectId = idOf((req.params as Body).id);
    const q = req.query as Record<string, string | undefined>;
    await getProject(pool, req.actor, projectId);
    return ok(await listRequirements(pool, req.actor, { projectId, status: q.status }));
  });

  app.get(prefix + '/:id', async req => {
    const id = idOf((req.params as Body).id);
    return ok(await getRequirementDetail(pool, req.actor, id));
  });

  app.post(prefix, async req => ok(await tx(pool, db => saveRequirement(db, req.actor, asObject(req.body)))));

  const updateHandler = async (req: { actor: Actor; params: unknown; body: unknown }) =>
    ok(await tx(pool, db => saveRequirement(db, req.actor, asObject(req.body), idOf((req.params as Body).id))));

  app.put(prefix + '/:id', updateHandler);
  app.patch(prefix + '/:id', updateHandler);

  app.patch(prefix + '/:id/status', async req =>
    ok(await tx(pool, db => changeStatus(db, req.actor, idOf((req.params as Body).id), asObject(req.body))))
  );

  app.post(prefix + '/:id/review', async req => {
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    const decision = option(input.decision, ['approved', 'rejected', 'changes_requested'] as const);
    const targetStatus: RequirementStatus = decision === 'changes_requested' ? 'draft' : decision;
    return ok(await tx(pool, async db => {
      if (decision === 'changes_requested') {
        const { req: item } = await lockRequirement(db, req.actor, id);
        requireAction(req.actor, 'requirement:review');
        if (item.proposerId === req.actor.memberId && req.actor.scope !== 'all') {
          fail(403, '提出人不能自行评审自己的需求');
        }
        checkVersion(input, item);
        if (item.status !== 'reviewing') fail(409, '仅评审中的需求可退回修改');
        const comment = text(input.comment ?? '', '评审意见', 2000, false);
        await db.query(
          `UPDATE requirements
           SET status='draft', reviewer_id=$1, review_comment=$2, reviewed_at=now(), updated_at=now(), version=version+1
           WHERE id=$3`,
          [req.actor.memberId, comment, id]
        );
        await db.query(
          `INSERT INTO requirement_reviews(requirement_id, reviewer_id, decision, comment, from_status, to_status)
           VALUES ($1,$2,'changes_requested',$3,$4,'draft')`,
          [id, req.actor.memberId, comment, item.status]
        );
        await sendNotification(db, {
          recipientId: item.proposerId,
          senderId: req.actor.memberId,
          category: 'requirement',
          title: `需求需修改：${item.title}`,
          content: comment || `${req.actor.name} 将需求 ${item.code} 退回草稿`,
          route: '#/requirements?id=' + id,
          targetType: 'requirement',
          targetId: id
        });
        await audit(db, req.actor, 'requirement.review', id, { decision, comment });
        return getRequirementDetail(db, req.actor, id);
      }
      return changeStatus(db, req.actor, id, { ...input, status: targetStatus });
    }));
  });

  app.post(prefix + '/:id/tasks', async req => {
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    const taskIds = input.taskIds ? idsOf(input.taskIds) : [idOf(input.taskId, '任务ID')];
    return ok(await tx(pool, async db => {
      const { project, req: item } = await lockRequirement(db, req.actor, id);
      if (!item.canEdit) fail(403, '没有关联任务的权限');
      await validateSameProjectTasks(db, req.actor, project.id, taskIds);
      await db.query(
        `INSERT INTO requirement_tasks(project_id, requirement_id, task_id, created_by)
         SELECT $1, $2, unnest($3::uuid[]), $4 ON CONFLICT DO NOTHING`,
        [project.id, id, taskIds, req.actor.memberId]
      );
      await audit(db, req.actor, 'requirement.link_tasks', id, { taskIds });
      return getRequirementDetail(db, req.actor, id);
    }));
  });

  app.delete(prefix + '/:id/tasks/:taskId', async req => {
    const params = req.params as Body;
    const id = idOf(params.id);
    const taskId = idOf(params.taskId, '任务ID');
    return ok(await tx(pool, async db => {
      const { req: item } = await lockRequirement(db, req.actor, id);
      if (!item.canEdit) fail(403, '没有解除任务关联的权限');
      await db.query('DELETE FROM requirement_tasks WHERE requirement_id=$1 AND task_id=$2', [id, taskId]);
      await audit(db, req.actor, 'requirement.unlink_task', id, { taskId });
      return getRequirementDetail(db, req.actor, id);
    }));
  });

  app.delete(prefix + '/:id', async req => {
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const { req: item } = await lockRequirement(db, req.actor, id);
      if (!item.canEdit) fail(403, '没有归档此需求的权限');
      await db.query('UPDATE requirements SET archived_at=now(), updated_at=now(), version=version+1 WHERE id=$1', [id]);
      await audit(db, req.actor, 'requirement.archive', id);
      return { id };
    }));
  });
}
