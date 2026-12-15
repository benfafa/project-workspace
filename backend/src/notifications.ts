import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { asObject, fail, idOf, ok, tx } from './platform.js';
import { option, type Body, type DB } from './project-utils.js';

export const notificationCategories = [
  'approval', 'requirement', 'timesheet', 'report', 'document', 'knowledge', 'announcement', 'evaluation', 'system'
] as const;
export type NotificationCategory = typeof notificationCategories[number];

export interface NotifyInput {
  recipientId: string;
  senderId?: string | null;
  category: NotificationCategory;
  title: string;
  content?: string;
  route?: string;
  targetType?: string;
  targetId?: string | null;
}

export async function sendNotification(db: DB, input: NotifyInput) {
  if (!input.recipientId || (input.senderId && input.recipientId === input.senderId)) return null;
  const { rows: [row] } = await db.query(
    `INSERT INTO notifications(recipient_id, sender_id, category, title, content, route, target_type, target_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
     RETURNING id`,
    [
      input.recipientId,
      input.senderId ?? null,
      input.category,
      input.title.slice(0, 300),
      (input.content ?? '').slice(0, 2000),
      (input.route ?? '').slice(0, 300),
      (input.targetType ?? '').slice(0, 64),
      input.targetId ?? null
    ]
  );
  return row.id as string;
}

export async function countUnreadNotifications(db: DB, memberId: string): Promise<number> {
  const { rows: [row] } = await db.query<{ count: number }>(
    'SELECT count(*)::int AS count FROM notifications WHERE recipient_id=$1 AND read_at IS NULL',
    [memberId]
  );
  return row?.count ?? 0;
}

export async function registerNotifications(app: FastifyInstance, pool: Pool) {
  const prefix = '/api/v1/notifications';

  app.get(prefix, async req => {
    const q = req.query as Record<string, string | undefined>;
    const unreadOnly = q.unread === '1' || q.unread === 'true';
    const category = q.category ? option(q.category, notificationCategories) : null;
    const limit = q.limit ? Number(q.limit) : 100;
    if (!Number.isInteger(limit) || limit < 1 || limit > 200) fail(400, '分页参数无效');

    const [itemsRes, unreadCount] = await Promise.all([
      pool.query(
        `SELECT n.id, n.category, n.title, n.content, n.route, n.target_type AS "targetType",
                n.target_id AS "targetId", n.read_at AS "readAt", n.created_at AS "createdAt",
                n.sender_id AS "senderId", COALESCE(m.name, '系统') AS "senderName"
         FROM notifications n
         LEFT JOIN members m ON m.id = n.sender_id
         WHERE n.recipient_id = $1
           AND ($2::boolean = false OR n.read_at IS NULL)
           AND ($3::text IS NULL OR n.category = $3)
         ORDER BY n.created_at DESC, n.id DESC
         LIMIT $4`,
        [req.actor.memberId, unreadOnly, category, limit]
      ),
      countUnreadNotifications(pool, req.actor.memberId)
    ]);

    return ok({
      items: itemsRes.rows.map(r => ({ ...r, read: r.readAt !== null })),
      unreadCount
    });
  });

  app.put(prefix + '/read-all', async req => {
    const q = req.query as Record<string, string | undefined>;
    const body = req.body && typeof req.body === 'object' ? asObject(req.body) : {};
    const rawCat = (body.category ?? q.category) as string | undefined;
    const category = rawCat ? option(rawCat, notificationCategories) : null;

    return ok(await tx(pool, async db => {
      const updated = await db.query(
        `UPDATE notifications SET read_at = now()
         WHERE recipient_id = $1 AND read_at IS NULL AND ($2::text IS NULL OR category = $2)`,
        [req.actor.memberId, category]
      );
      const unreadCount = await countUnreadNotifications(db, req.actor.memberId);
      return { updated: updated.rowCount ?? 0, unreadCount };
    }));
  });

  app.put(prefix + '/:id/read', async req => {
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const res = await db.query(
        `UPDATE notifications SET read_at = COALESCE(read_at, now())
         WHERE id = $1 AND recipient_id = $2
         RETURNING id, read_at AS "readAt"`,
        [id, req.actor.memberId]
      );
      if (!res.rowCount) fail(404, '通知不存在或无权访问');
      const unreadCount = await countUnreadNotifications(db, req.actor.memberId);
      return { id, readAt: res.rows[0].readAt, read: true, unreadCount };
    }));
  });
}
