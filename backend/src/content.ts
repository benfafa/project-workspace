import type { FastifyInstance } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, accessArgs, activeMembers, canManage, canSeeProject,
  checkVersion, getProject, option, readId, text
} from './project-utils.js';
import { sendNotification } from './notifications.js';

const prdStatuses = ['draft', 'reviewing', 'approved', 'archived'] as const;
const knowledgeVisibilities = ['public', 'project', 'department'] as const;
const announcementScopes = ['all', 'department', 'project'] as const;
const evaluationTargetTypes = ['weekly_report', 'task', 'member'] as const;

export const canSeeKnowledge = `k.archived_at IS NULL AND (
  k.visibility = 'public'
  OR (k.visibility = 'department' AND ($2::text = 'all' OR k.department_id = $3::uuid))
  OR (k.visibility = 'project' AND EXISTS (
    SELECT 1 FROM projects p WHERE p.id = k.project_id AND ${canSeeProject}
  ))
)`;

export const canSeeAnnouncement = `a.archived_at IS NULL AND (
  a.scope = 'all'
  OR (a.scope = 'department' AND ($2::text = 'all' OR a.department_id = $3::uuid))
  OR (a.scope = 'project' AND EXISTS (
    SELECT 1 FROM projects p WHERE p.id = a.project_id AND ${canSeeProject}
  ))
)`;

export async function listPrds(db: DB, actor: Actor, filter: { projectId?: string; id?: string } = {}) {
  requireAction(actor, 'project:view');
  requireAction(actor, 'prd:view');
  const projectId = filter.projectId ? idOf(filter.projectId) : null;
  const id = filter.id ? idOf(filter.id) : null;
  const res = await db.query(
    `SELECT prd.id, prd.project_id AS "projectId", p.name AS "projectName", p.manager_id AS "managerId",
            prd.requirement_id AS "requirementId", COALESCE(r.title, '') AS "requirementTitle",
            prd.title, prd.content, prd.version_label AS "versionLabel", prd.status,
            prd.author_id AS "authorId", m.name AS "authorName", prd.version,
            prd.created_at AS "createdAt", prd.updated_at AS "updatedAt"
     FROM prds prd
     JOIN projects p ON p.id = prd.project_id
     JOIN members m ON m.id = prd.author_id
     LEFT JOIN requirements r ON r.id = prd.requirement_id AND r.archived_at IS NULL
     WHERE prd.archived_at IS NULL AND ${canSeeProject}
       AND ($4::uuid IS NULL OR prd.project_id = $4)
       AND ($5::uuid IS NULL OR prd.id = $5)
     ORDER BY prd.updated_at DESC, prd.id DESC`,
    [...accessArgs(actor), projectId, id]
  );
  return res.rows.map(row => ({
    ...row,
    canEdit: actor.actions.includes('prd:edit') && (row.authorId === actor.memberId || canManage(actor, row.managerId))
  }));
}

export async function listKnowledge(
  db: DB,
  actor: Actor,
  filter: { category?: string; projectId?: string; favoriteOnly?: boolean; id?: string } = {}
) {
  requireAction(actor, 'knowledge:view');
  const projectId = filter.projectId ? idOf(filter.projectId) : null;
  const category = filter.category ? text(filter.category, '分类', 64, false) : null;
  const id = filter.id ? idOf(filter.id) : null;
  const res = await db.query(
    `SELECT k.id, k.title, k.category, k.content, k.tags, k.visibility,
            k.project_id AS "projectId", COALESCE(p.name, '') AS "projectName", p.manager_id AS "managerId",
            k.department_id AS "departmentId", COALESCE(d.name, '') AS "departmentName",
            k.author_id AS "authorId", m.name AS "authorName", k.version,
            k.created_at AS "createdAt", k.updated_at AS "updatedAt",
            EXISTS (SELECT 1 FROM knowledge_favorites f WHERE f.article_id = k.id AND f.member_id = $1) AS favorited,
            (SELECT count(*)::int FROM knowledge_favorites f WHERE f.article_id = k.id) AS "favoriteCount"
     FROM knowledge_articles k
     JOIN members m ON m.id = k.author_id
     LEFT JOIN projects p ON p.id = k.project_id
     LEFT JOIN departments d ON d.id = k.department_id
     WHERE ${canSeeKnowledge}
       AND ($4::uuid IS NULL OR k.project_id = $4)
       AND ($5::text IS NULL OR k.category = $5)
       AND ($6::uuid IS NULL OR k.id = $6)
       AND (NOT $7::boolean OR EXISTS (SELECT 1 FROM knowledge_favorites f WHERE f.article_id = k.id AND f.member_id = $1))
     ORDER BY k.updated_at DESC, k.id DESC`,
    [...accessArgs(actor), projectId, category || null, id, filter.favoriteOnly === true]
  );
  return res.rows.map(r => ({
    ...r,
    canEdit: actor.actions.includes('knowledge:edit') &&
      (r.authorId === actor.memberId || actor.scope === 'all' || (r.managerId && canManage(actor, r.managerId)))
  }));
}

export async function listAnnouncements(db: DB, actor: Actor, filter: { scope?: string; id?: string } = {}) {
  requireAction(actor, 'announcement:view');
  const scope = filter.scope ? option(filter.scope, announcementScopes) : null;
  const id = filter.id ? idOf(filter.id) : null;
  const res = await db.query(
    `SELECT a.id, a.title, a.content, a.scope,
            a.department_id AS "departmentId", COALESCE(d.name, '') AS "departmentName",
            a.project_id AS "projectId", COALESCE(p.name, '') AS "projectName", p.manager_id AS "managerId",
            a.pinned, a.author_id AS "authorId", m.name AS "authorName", a.version,
            a.created_at AS "createdAt", a.updated_at AS "updatedAt",
            EXISTS (SELECT 1 FROM announcement_reads r WHERE r.announcement_id = a.id AND r.member_id = $1) AS read,
            (SELECT count(*)::int FROM announcement_reads r WHERE r.announcement_id = a.id) AS "readCount",
            (SELECT count(*)::int FROM announcement_comments c WHERE c.announcement_id = a.id AND c.deleted_at IS NULL) AS "commentCount"
     FROM announcements a
     JOIN members m ON m.id = a.author_id
     LEFT JOIN departments d ON d.id = a.department_id
     LEFT JOIN projects p ON p.id = a.project_id
     WHERE ${canSeeAnnouncement}
       AND ($4::text IS NULL OR a.scope = $4)
       AND ($5::uuid IS NULL OR a.id = $5)
     ORDER BY a.pinned DESC, a.created_at DESC, a.id DESC`,
    [...accessArgs(actor), scope, id]
  );
  return res.rows.map(r => ({
    ...r,
    canEdit: actor.actions.includes('announcement:publish') &&
      (r.authorId === actor.memberId || actor.scope === 'all' || (r.managerId && canManage(actor, r.managerId)))
  }));
}

async function canMemberSeeKnowledge(db: PoolClient, articleId: string, recipientId: string): Promise<boolean> {
  const { rows: [m] } = await db.query<{ department_id: string | null; data_scope: string }>(
    `SELECT m.department_id, COALESCE(r.data_scope, 'project') AS data_scope
     FROM members m
     LEFT JOIN accounts a ON a.member_id = m.id AND a.enabled
     LEFT JOIN account_roles ar ON ar.account_id = a.id
     LEFT JOIN roles r ON r.code = ar.role_code
     WHERE m.id = $1 AND m.status = 'active'`,
    [recipientId]
  );
  if (!m) return false;
  const visible = await db.query(
    `SELECT 1 FROM knowledge_articles k WHERE k.id = $4 AND ${canSeeKnowledge}`,
    [recipientId, m.data_scope, m.department_id, articleId]
  );
  return (visible.rowCount ?? 0) > 0;
}

export async function registerContent(app: FastifyInstance, pool: Pool) {
  // ---- PRDs ----
  app.get('/api/v1/prds', async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listPrds(pool, req.actor, { projectId: q.projectId }));
  });
  app.get('/api/v1/prds/:id', async req => {
    const row = (await listPrds(pool, req.actor, { id: idOf((req.params as Body).id) }))[0];
    if (!row) fail(404, 'PRD 不存在或无权访问');
    return ok(row);
  });
  app.post('/api/v1/prds', async req => {
    requireAction(req.actor, 'prd:edit');
    const input = asObject(req.body);
    const projectId = idOf(input.projectId, '项目ID');
    const requirementId = readId(input.requirementId);
    const title = text(input.title, 'PRD 标题', 300);
    const content = text(input.content ?? '', 'PRD 正文', 50000, false);
    const versionLabel = text(input.versionLabel ?? 'v1.0', '版本标签', 32);
    const status = option(input.status ?? 'draft', prdStatuses);

    return ok(await tx(pool, async db => {
      await getProject(db, req.actor, projectId, false);
      if (requirementId) {
        const found = await db.query(
          'SELECT 1 FROM requirements WHERE id=$1 AND project_id=$2 AND archived_at IS NULL',
          [requirementId, projectId]
        );
        if (!found.rowCount) fail(400, '关联需求必须属于当前项目');
      }
      const { rows: [created] } = await db.query<{ id: string }>(
        `INSERT INTO prds(project_id, requirement_id, title, content, version_label, status, author_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [projectId, requirementId, title, content, versionLabel, status, req.actor.memberId]
      );
      await audit(db, req.actor, 'prd.create', created.id, { projectId, title });
      return (await listPrds(db, req.actor, { id: created.id }))[0];
    }));
  });
  const updatePrd = async (req: { actor: Actor; params: unknown; body: unknown }) => {
    requireAction(req.actor, 'prd:edit');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    return ok(await tx(pool, async db => {
      const prev = (await listPrds(db, req.actor, { id }))[0];
      if (!prev) fail(404, 'PRD 不存在或无权访问');
      if (!prev.canEdit) fail(403, '没有编辑此 PRD 的权限');
      await db.query('SELECT id FROM prds WHERE id=$1 FOR UPDATE', [id]);
      checkVersion(input, prev);
      const title = text(input.title ?? prev.title, 'PRD 标题', 300);
      const content = text(input.content ?? prev.content, 'PRD 正文', 50000, false);
      const versionLabel = text(input.versionLabel ?? prev.versionLabel, '版本标签', 32);
      const status = option(input.status ?? prev.status, prdStatuses);
      const requirementId = input.requirementId === undefined ? prev.requirementId : readId(input.requirementId);
      if (requirementId) {
        const found = await db.query(
          'SELECT 1 FROM requirements WHERE id=$1 AND project_id=$2 AND archived_at IS NULL',
          [requirementId, prev.projectId]
        );
        if (!found.rowCount) fail(400, '关联需求必须属于当前项目');
      }
      await db.query(
        `UPDATE prds SET title=$1, content=$2, version_label=$3, status=$4, requirement_id=$5,
                         updated_at=now(), version=version+1 WHERE id=$6`,
        [title, content, versionLabel, status, requirementId, id]
      );
      await audit(db, req.actor, 'prd.update', id, { title, status });
      return (await listPrds(db, req.actor, { id }))[0];
    }));
  };
  app.put('/api/v1/prds/:id', updatePrd);
  app.patch('/api/v1/prds/:id', updatePrd);
  app.delete('/api/v1/prds/:id', async req => {
    requireAction(req.actor, 'prd:edit');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const prev = (await listPrds(db, req.actor, { id }))[0];
      if (!prev) fail(404, 'PRD 不存在或无权访问');
      if (!prev.canEdit) fail(403, '没有删除此 PRD 的权限');
      await db.query('UPDATE prds SET archived_at=now(), updated_at=now(), version=version+1 WHERE id=$1', [id]);
      await audit(db, req.actor, 'prd.archive', id);
      return { id };
    }));
  });

  // ---- Knowledge Base ----
  app.get('/api/v1/knowledge', async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listKnowledge(pool, req.actor, {
      category: q.category,
      projectId: q.projectId,
      favoriteOnly: q.favorite === '1' || q.favorite === 'true'
    }));
  });

  app.get('/api/v1/knowledge/recommendations', async req => {
    requireAction(req.actor, 'knowledge:view');
    const res = await pool.query(
      `SELECT rec.id, rec.article_id AS "articleId", k.title, k.category, rec.note,
              rec.sender_id AS "senderId", ms.name AS "senderName", rec.created_at AS "createdAt"
       FROM knowledge_recommendations rec
       JOIN knowledge_articles k ON k.id = rec.article_id
       JOIN members ms ON ms.id = rec.sender_id
       WHERE rec.recipient_id = $1 AND ${canSeeKnowledge}
       ORDER BY rec.created_at DESC`,
      accessArgs(req.actor)
    );
    return ok(res.rows);
  });

  app.post('/api/v1/knowledge', async req => {
    requireAction(req.actor, 'knowledge:edit');
    const input = asObject(req.body);
    const title = text(input.title, '知识标题', 300);
    const category = text(input.category ?? 'general', '分类', 64);
    const content = text(input.content ?? '', '正文内容', 50000, false);
    const visibility = option(input.visibility ?? 'public', knowledgeVisibilities);
    const projectId = visibility === 'project' ? idOf(input.projectId, '项目ID') : null;
    const departmentId = visibility === 'department' ? idOf(input.departmentId ?? req.actor.departmentId, '部门ID') : null;
    const tags = Array.isArray(input.tags)
      ? [...new Set(input.tags.map(t => text(t, '标签', 32)).filter(Boolean))].slice(0, 20)
      : [];

    return ok(await tx(pool, async db => {
      if (projectId) await getProject(db, req.actor, projectId, false);
      if (departmentId) {
        if (req.actor.scope !== 'all' && req.actor.departmentId !== departmentId) fail(403, '只能发布到本部门');
        const dep = await db.query('SELECT 1 FROM departments WHERE id=$1', [departmentId]);
        if (!dep.rowCount) fail(400, '部门不存在');
      }
      const { rows: [created] } = await db.query<{ id: string }>(
        `INSERT INTO knowledge_articles(title, category, content, tags, visibility, project_id, department_id, author_id)
         VALUES ($1,$2,$3,$4::text[],$5,$6,$7,$8) RETURNING id`,
        [title, category, content, tags, visibility, projectId, departmentId, req.actor.memberId]
      );
      await audit(db, req.actor, 'knowledge.create', created.id, { title, visibility });
      return (await listKnowledge(db, req.actor, { id: created.id }))[0];
    }));
  });

  const updateKnowledge = async (req: { actor: Actor; params: unknown; body: unknown }) => {
    requireAction(req.actor, 'knowledge:edit');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    return ok(await tx(pool, async db => {
      const prev = (await listKnowledge(db, req.actor, { id }))[0];
      if (!prev) fail(404, '知识条目不存在或无权访问');
      if (!prev.canEdit) fail(403, '没有编辑此知识条目的权限');
      await db.query('SELECT id FROM knowledge_articles WHERE id=$1 FOR UPDATE', [id]);
      checkVersion(input, prev);
      const title = text(input.title ?? prev.title, '知识标题', 300);
      const category = text(input.category ?? prev.category, '分类', 64);
      const content = text(input.content ?? prev.content, '正文内容', 50000, false);
      const tags = input.tags !== undefined
        ? (Array.isArray(input.tags) ? [...new Set(input.tags.map(t => text(t, '标签', 32)).filter(Boolean))].slice(0, 20) : fail(400, '标签格式无效'))
        : prev.tags;
      await db.query(
        `UPDATE knowledge_articles SET title=$1, category=$2, content=$3, tags=$4::text[],
                                       updated_at=now(), version=version+1 WHERE id=$5`,
        [title, category, content, tags, id]
      );
      await audit(db, req.actor, 'knowledge.update', id, { title });
      return (await listKnowledge(db, req.actor, { id }))[0];
    }));
  };
  app.put('/api/v1/knowledge/:id', updateKnowledge);
  app.patch('/api/v1/knowledge/:id', updateKnowledge);

  app.delete('/api/v1/knowledge/:id', async req => {
    requireAction(req.actor, 'knowledge:edit');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const prev = (await listKnowledge(db, req.actor, { id }))[0];
      if (!prev) fail(404, '知识条目不存在或无权访问');
      if (!prev.canEdit) fail(403, '没有删除此知识条目的权限');
      await db.query('UPDATE knowledge_articles SET archived_at=now(), updated_at=now(), version=version+1 WHERE id=$1', [id]);
      await audit(db, req.actor, 'knowledge.archive', id);
      return { id };
    }));
  });

  app.post('/api/v1/knowledge/:id/favorite', async req => {
    requireAction(req.actor, 'knowledge:view');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const found = (await listKnowledge(db, req.actor, { id }))[0];
      if (!found) fail(404, '知识条目不存在或无权访问');
      await db.query(
        'INSERT INTO knowledge_favorites(article_id, member_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id, req.actor.memberId]
      );
      return { articleId: id, favorited: true };
    }));
  });

  app.delete('/api/v1/knowledge/:id/favorite', async req => {
    requireAction(req.actor, 'knowledge:view');
    const id = idOf((req.params as Body).id);
    await pool.query('DELETE FROM knowledge_favorites WHERE article_id=$1 AND member_id=$2', [id, req.actor.memberId]);
    return ok({ articleId: id, favorited: false });
  });

  app.post('/api/v1/knowledge/:id/recommend', async req => {
    requireAction(req.actor, 'knowledge:view');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    const recipientId = idOf(input.recipientId, '接收人ID');
    if (recipientId === req.actor.memberId) fail(400, '不能推荐给自己');
    const note = text(input.note ?? '', '推荐语', 500, false);

    return ok(await tx(pool, async db => {
      const found = (await listKnowledge(db, req.actor, { id }))[0];
      if (!found) fail(404, '知识条目不存在或无权访问');
      await activeMembers(db, [recipientId]);
      if (!(await canMemberSeeKnowledge(db, id, recipientId))) {
        fail(403, '目标接收人无权查看此知识条目');
      }
      const { rows: [rec] } = await db.query(
        `INSERT INTO knowledge_recommendations(article_id, sender_id, recipient_id, note)
         VALUES ($1,$2,$3,$4) RETURNING id, created_at AS "createdAt"`,
        [id, req.actor.memberId, recipientId, note]
      );
      await sendNotification(db, {
        recipientId,
        senderId: req.actor.memberId,
        category: 'knowledge',
        title: `${req.actor.name} 向你推荐了知识：${found.title}`,
        content: note || found.category,
        route: '#/knowledge?id=' + id,
        targetType: 'knowledge',
        targetId: id
      });
      await audit(db, req.actor, 'knowledge.recommend', id, { recipientId });
      return rec;
    }));
  });

  // ---- Announcements ----
  app.get('/api/v1/announcements', async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok(await listAnnouncements(pool, req.actor, { scope: q.scope }));
  });

  app.get('/api/v1/announcements/:id', async req => {
    const id = idOf((req.params as Body).id);
    const item = (await listAnnouncements(pool, req.actor, { id }))[0];
    if (!item) fail(404, '公告不存在或无权查看');
    const comments = await pool.query(
      `SELECT c.id, c.member_id AS "memberId", m.name AS "memberName", c.content, c.created_at AS "createdAt"
       FROM announcement_comments c
       JOIN members m ON m.id = c.member_id
       WHERE c.announcement_id = $1 AND c.deleted_at IS NULL
       ORDER BY c.created_at ASC`,
      [id]
    );
    return ok({
      ...item,
      comments: comments.rows.map(c => ({
        ...c,
        canDelete: c.memberId === req.actor.memberId || req.actor.scope === 'all' || item.canEdit
      }))
    });
  });

  app.post('/api/v1/announcements', async req => {
    requireAction(req.actor, 'announcement:publish');
    const input = asObject(req.body);
    const title = text(input.title, '公告标题', 300);
    const content = text(input.content, '公告内容', 50000);
    const scope = option(input.scope ?? 'all', announcementScopes);
    const pinned = input.pinned === true;
    const departmentId = scope === 'department' ? idOf(input.departmentId ?? req.actor.departmentId, '部门ID') : null;
    const projectId = scope === 'project' ? idOf(input.projectId, '项目ID') : null;

    return ok(await tx(pool, async db => {
      if (projectId) await getProject(db, req.actor, projectId, false);
      if (departmentId) {
        if (req.actor.scope !== 'all' && req.actor.departmentId !== departmentId) fail(403, '只能发布本部门公告');
        const dep = await db.query('SELECT 1 FROM departments WHERE id=$1', [departmentId]);
        if (!dep.rowCount) fail(400, '部门不存在');
      }
      const { rows: [created] } = await db.query<{ id: string }>(
        `INSERT INTO announcements(title, content, scope, department_id, project_id, pinned, author_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [title, content, scope, departmentId, projectId, pinned, req.actor.memberId]
      );
      await audit(db, req.actor, 'announcement.create', created.id, { title, scope, pinned });
      return (await listAnnouncements(db, req.actor, { id: created.id }))[0];
    }));
  });

  const updateAnnouncement = async (req: { actor: Actor; params: unknown; body: unknown }) => {
    requireAction(req.actor, 'announcement:publish');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    return ok(await tx(pool, async db => {
      const prev = (await listAnnouncements(db, req.actor, { id }))[0];
      if (!prev) fail(404, '公告不存在或无权查看');
      if (!prev.canEdit) fail(403, '没有编辑此公告的权限');
      await db.query('SELECT id FROM announcements WHERE id=$1 FOR UPDATE', [id]);
      checkVersion(input, prev);
      const title = text(input.title ?? prev.title, '公告标题', 300);
      const content = text(input.content ?? prev.content, '公告内容', 50000);
      const pinned = input.pinned !== undefined ? input.pinned === true : prev.pinned;
      await db.query(
        'UPDATE announcements SET title=$1, content=$2, pinned=$3, updated_at=now(), version=version+1 WHERE id=$4',
        [title, content, pinned, id]
      );
      await audit(db, req.actor, 'announcement.update', id, { title, pinned });
      return (await listAnnouncements(db, req.actor, { id }))[0];
    }));
  };
  app.put('/api/v1/announcements/:id', updateAnnouncement);
  app.patch('/api/v1/announcements/:id', updateAnnouncement);

  app.delete('/api/v1/announcements/:id', async req => {
    requireAction(req.actor, 'announcement:publish');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const prev = (await listAnnouncements(db, req.actor, { id }))[0];
      if (!prev) fail(404, '公告不存在或无权查看');
      if (!prev.canEdit) fail(403, '没有删除此公告的权限');
      await db.query('UPDATE announcements SET archived_at=now(), updated_at=now(), version=version+1 WHERE id=$1', [id]);
      await audit(db, req.actor, 'announcement.archive', id);
      return { id };
    }));
  });

  app.post('/api/v1/announcements/:id/read', async req => {
    requireAction(req.actor, 'announcement:view');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const item = (await listAnnouncements(db, req.actor, { id }))[0];
      if (!item) fail(404, '公告不存在或无权查看');
      await db.query(
        'INSERT INTO announcement_reads(announcement_id, member_id) VALUES ($1,$2) ON CONFLICT DO NOTHING',
        [id, req.actor.memberId]
      );
      return { id, read: true };
    }));
  });

  app.post('/api/v1/announcements/:id/comments', async req => {
    requireAction(req.actor, 'announcement:view');
    const id = idOf((req.params as Body).id);
    const input = asObject(req.body);
    const content = text(input.content, '评论内容', 5000);
    return ok(await tx(pool, async db => {
      const item = (await listAnnouncements(db, req.actor, { id }))[0];
      if (!item) fail(404, '公告不存在或无权查看');
      const { rows: [c] } = await db.query(
        `INSERT INTO announcement_comments(announcement_id, member_id, content)
         VALUES ($1,$2,$3) RETURNING id, member_id AS "memberId", content, created_at AS "createdAt"`,
        [id, req.actor.memberId, content]
      );
      await audit(db, req.actor, 'announcement.comment', c.id, { announcementId: id });
      return { ...c, memberName: req.actor.name, canDelete: true };
    }));
  });

  app.delete('/api/v1/announcements/comments/:id', async req => {
    requireAction(req.actor, 'announcement:view');
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const { rows: [c] } = await db.query<{ id: string; announcement_id: string; member_id: string }>(
        'SELECT id, announcement_id, member_id FROM announcement_comments WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
        [id]
      );
      if (!c) fail(404, '评论不存在');
      const ann = (await listAnnouncements(db, req.actor, { id: c.announcement_id }))[0];
      if (!ann) fail(404, '公告不存在或无权查看');
      if (c.member_id !== req.actor.memberId && req.actor.scope !== 'all' && !ann.canEdit) {
        fail(403, '没有删除此评论的权限');
      }
      await db.query('UPDATE announcement_comments SET deleted_at=now() WHERE id=$1', [id]);
      await audit(db, req.actor, 'announcement.comment_delete', id);
      return { id };
    }));
  });

  // ---- Evaluations ----
  async function queryEvaluations(db: DB, actor: Actor, mineOnly: boolean) {
    requireAction(actor, 'evaluation:view');
    const res = await db.query(
      `SELECT e.id, e.target_type AS "targetType", e.target_id AS "targetId",
              e.member_id AS "memberId", mm.name AS "memberName",
              e.evaluator_id AS "evaluatorId", me.name AS "evaluatorName",
              e.score, e.comment, e.period, e.created_at AS "createdAt"
       FROM evaluations e
       JOIN members mm ON mm.id = e.member_id
       JOIN members me ON me.id = e.evaluator_id
       WHERE (
         e.member_id = $1 OR e.evaluator_id = $1 OR (
           NOT $4::boolean AND (
             $2::text = 'all'
             OR ($2 = 'department' AND mm.department_id = $3::uuid)
           )
         )
       )
       ORDER BY e.created_at DESC`,
      [actor.memberId, actor.scope, actor.departmentId, mineOnly]
    );
    return res.rows;
  }

  app.get('/api/v1/evaluations/mine', async req => ok(await queryEvaluations(pool, req.actor, true)));
  app.get('/api/v1/evaluations', async req => ok(await queryEvaluations(pool, req.actor, false)));

  app.post('/api/v1/evaluations', async req => {
    requireAction(req.actor, 'evaluation:create');
    const input = asObject(req.body);
    const targetType = option(input.targetType ?? 'member', evaluationTargetTypes);
    const score = Number(input.score);
    if (!Number.isInteger(score) || score < 1 || score > 5) fail(400, '评分需为 1 至 5 的整数');
    const comment = text(input.comment ?? '', '评价意见', 5000, false);
    const period = text(input.period ?? '', '评价周期', 64, false);

    return ok(await tx(pool, async db => {
      let memberId = readId(input.memberId);
      let targetId = readId(input.targetId);
      if (targetType === 'weekly_report') {
        targetId = idOf(targetId, '周报ID');
        const { rows: [wr] } = await db.query<{ member_id: string; week_start: string }>(
          'SELECT member_id, week_start FROM weekly_reports WHERE id=$1',
          [targetId]
        );
        if (!wr) fail(404, '关联周报不存在');
        memberId = wr.member_id;
      } else if (targetType === 'task') {
        targetId = idOf(targetId, '任务ID');
        const { rows: [t] } = await db.query<{ assignee_id: string | null }>(
          `SELECT t.assignee_id FROM tasks t JOIN projects p ON p.id=t.project_id
           WHERE t.id=$4 AND ${canSeeProject}`,
          [...accessArgs(req.actor), targetId]
        );
        if (!t) fail(404, '关联任务不存在或无权访问');
        memberId = memberId || t.assignee_id;
      }
      if (!memberId) fail(400, '请指定被评价成员');
      if (!targetId) targetId = memberId;
      if (memberId === req.actor.memberId) fail(400, '不能评价自己');
      await activeMembers(db, [memberId]);

      const { rows: [created] } = await db.query(
        `INSERT INTO evaluations(target_type, target_id, member_id, evaluator_id, score, comment, period)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         RETURNING id, target_type AS "targetType", target_id AS "targetId",
                   member_id AS "memberId", evaluator_id AS "evaluatorId",
                   score, comment, period, created_at AS "createdAt"`,
        [targetType, targetId, memberId, req.actor.memberId, score, comment, period]
      );
      await sendNotification(db, {
        recipientId: memberId,
        senderId: req.actor.memberId,
        category: 'evaluation',
        title: `${req.actor.name} 对你提交了工作评价（${score} 分）`,
        content: comment || period,
        route: '#/evaluations',
        targetType: 'evaluation',
        targetId: created.id
      });
      await audit(db, req.actor, 'evaluation.create', created.id, { targetType, targetId, memberId, score });
      return created;
    }));
  });
}
