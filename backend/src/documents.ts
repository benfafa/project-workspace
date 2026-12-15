import {alertTask} from './task-alerts.js';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import type { Pool } from 'pg';
import { type Actor, audit, fail, idOf, ok, requireAction, tx } from './platform.js';
import {
  type Body, type DB, accessArgs, canManage, canSeeProject, canSeeTask, fields, getProject, option, readId, text
} from './project-utils.js';

const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;
const visibilities = ['project', 'personal', 'public'] as const;

export function resolveUploadDir(override?: string): string {
  if (override) return override;
  if (process.env.WORKSPACE_UPLOAD_DIR) return process.env.WORKSPACE_UPLOAD_DIR;
  const home = process.env.WORKSPACE_HOME || join(homedir(), '.local/share/project-workspace');
  return join(home, 'uploads');
}

export const canSeeDocument = `d.archived_at IS NULL AND (d.task_id IS NULL OR EXISTS (
  SELECT 1 FROM tasks t JOIN accounts a ON a.member_id=$1 JOIN account_roles ar ON ar.account_id=a.id
  WHERE t.id=d.task_id AND t.project_id=d.project_id AND ${canSeeTask}
    AND (SELECT count(*) FROM role_permissions rp WHERE rp.role_code=ar.role_code AND permission_key IN ('task:view','project:view'))=2
)) AND (
  d.visibility = 'public'
  OR (d.visibility = 'personal' AND (d.uploaded_by = $1::uuid OR $2::text = 'all'))
  OR (d.visibility = 'project' AND EXISTS (
    SELECT 1 FROM projects p WHERE p.id = d.project_id AND ${canSeeProject}
  ))
)`;

export interface DocumentRow {
  id: string;
  title: string;
  description: string;
  visibility: 'project' | 'personal' | 'public';
  projectId: string | null;
  projectName: string;
  managerId: string | null;
  category: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  sha256: string;
  customFields: Body;
  uploadedBy: string;
  uploaderName: string;
  createdAt: Date;
  updatedAt: Date;
  canDelete: boolean;
}

export async function listDocuments(
  db: DB,
  actor: Actor,
  filter: { projectId?: string; visibility?: string; category?: string; id?: string } = {}
): Promise<DocumentRow[]> {
  requireAction(actor, 'document:view');
  const projectId = filter.projectId ? idOf(filter.projectId) : null;
  const visibility = filter.visibility ? option(filter.visibility, visibilities) : null;
  const category = filter.category ? text(filter.category, '分类', 64, false) : null;
  const id = filter.id ? idOf(filter.id) : null;

  const res = await db.query<DocumentRow>(
    `SELECT d.id, d.title, d.description, d.visibility, d.project_id AS "projectId",
            COALESCE(p.name, '') AS "projectName", p.manager_id AS "managerId",
            d.category, d.filename, d.mime_type AS "mimeType",
            d.size_bytes::bigint AS "sizeBytes", d.sha256, d.custom_fields AS "customFields",
            d.uploaded_by AS "uploadedBy", m.name AS "uploaderName",
            d.created_at AS "createdAt", d.updated_at AS "updatedAt"
     FROM documents d
     JOIN members m ON m.id = d.uploaded_by
     LEFT JOIN projects p ON p.id = d.project_id
     WHERE ${canSeeDocument}
       AND ($4::uuid IS NULL OR d.project_id = $4)
       AND ($5::text IS NULL OR d.visibility = $5)
       AND ($6::text IS NULL OR d.category = $6)
       AND ($7::uuid IS NULL OR d.id = $7)
     ORDER BY d.created_at DESC, d.id DESC`,
    [...accessArgs(actor), projectId, visibility, category || null, id]
  );

  return res.rows.map(r => ({
    ...r,
    sizeBytes: Number(r.sizeBytes),
    canDelete: (r.uploadedBy === actor.memberId && (r.visibility === 'personal' || actor.actions.includes('document:delete')))
      || (actor.actions.includes('document:delete') && (actor.scope === 'all' || (r.managerId !== null && canManage(actor, r.managerId))))
  }));
}

async function readStreamLimited(stream: Readable, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of stream) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > maxBytes) fail(413, '上传文件超出 20MB 限制');
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function safeFilename(raw: string): string {
  const clean = basename(raw || 'file').replace(/[\r\n\0"/\\]/g, '_').trim();
  return (clean || 'file').slice(0, 255);
}

export async function registerDocuments(app: FastifyInstance, pool: Pool, uploadDirOverride?: string) {
  const prefix = '/api/v1/documents';
  const uploadDir = resolveUploadDir(uploadDirOverride);

  app.get(prefix, async req => {
    const q = req.query as Record<string, string | undefined>;
    return ok((await listDocuments(pool, req.actor, {
      projectId: q.projectId,
      visibility: q.visibility,
      category: q.category
    })).filter(d=>!req.actor.mcpProjects||req.actor.mcpProjects.includes(d.projectId||"")));
  });

  app.post(prefix, async req => {
    requireAction(req.actor, 'document:upload');
    const contentType = req.headers['content-type'] || '';
    if (!contentType.toLowerCase().startsWith('multipart/form-data')) {
      fail(400, '请使用 multipart/form-data 上传文档');
    }

    const rawBody = req.body as Readable | Buffer;
    const buffer = Buffer.isBuffer(rawBody)
      ? rawBody
      : await readStreamLimited(rawBody, MAX_UPLOAD_BYTES + 256 * 1024);

    let form: FormData;
    try {
      form = await new Response(new Uint8Array(buffer), { headers: { 'content-type': contentType } }).formData();
    } catch {
      fail(400, '上传表单格式无效');
    }

    const fileEntry = form.get('file');
    if (!(fileEntry instanceof File)) fail(400, '请选择要上传的文件');
    if (fileEntry.size > MAX_UPLOAD_BYTES) fail(413, '上传文件超出 20MB 限制');

    const fileBytes = Buffer.from(await fileEntry.arrayBuffer());
    const filename = safeFilename(fileEntry.name);
    const mimeType = (fileEntry.type || 'application/octet-stream').slice(0, 128);
    const sha256 = createHash('sha256').update(fileBytes).digest('hex');

    const rawTitle = form.get('title');
    const title = text(typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle : filename, '文档标题', 300);
    const rawDesc = form.get('description');
    const description = text(typeof rawDesc === 'string' ? rawDesc : '', '文档说明', 5000, false);
    const rawVis = form.get('visibility');
    const visibility = option(typeof rawVis === 'string' && rawVis ? rawVis : 'project', visibilities);
    const rawCat = form.get('category');
    const category = text(typeof rawCat === 'string' && rawCat.trim() ? rawCat : 'general', '分类', 64);
    const rawProject = form.get('projectId');
    const projectId = visibility === 'project' ? idOf(typeof rawProject === 'string' ? rawProject : '', '项目ID') : null;
    if (visibility !== 'project' && typeof rawProject === 'string' && rawProject.trim()) {
      fail(400, '个人或公开文档不应绑定项目');
    }
    const rawCustom = form.get('customFields');
    let customFieldsInput: Body | undefined;
    if (typeof rawCustom === 'string' && rawCustom.trim()) {
      try { customFieldsInput = JSON.parse(rawCustom); }
      catch { fail(400, '自定义字段格式错误'); }
    }

    const storageKey = randomUUID();
    const targetPath = join(uploadDir, storageKey);
    await mkdir(uploadDir, { recursive: true, mode: 0o700 });
    await writeFile(targetPath, fileBytes, { mode: 0o600 });

    try {
      const created = await tx(pool, async db => {
        const taskId=readId(form.get('taskId'));
        if (projectId) await getProject(db, req.actor, projectId, !!taskId);
        if(taskId){
          requireAction(req.actor,'task:view');
          requireAction(req.actor,'task:edit');
          const found=await db.query(`SELECT 1 FROM tasks t WHERE t.id=$3 AND t.project_id=$4 AND ${canSeeTask}`,[req.actor.memberId,req.actor.scope,taskId,projectId]);
          if(!found.rowCount)fail(404,'任务不属于当前项目或不可访问');
        }
        const customFields = await fields(db, 'document', customFieldsInput ? { customFields: customFieldsInput } : {});
        const { rows: [row] } = await db.query<{ id: string }>(
          `INSERT INTO documents(
             title, description, visibility, project_id, category, filename,
             mime_type, size_bytes, sha256, storage_key, custom_fields, uploaded_by
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12)
           RETURNING id`,
          [
            title, description, visibility, projectId, category, filename,
            mimeType, fileBytes.length, sha256, storageKey, JSON.stringify(customFields), req.actor.memberId
          ]
        );
        if(taskId){
          await db.query('UPDATE documents SET task_id=$2 WHERE id=$1',[row.id,taskId]);
          await db.query("INSERT INTO task_events(task_id,actor_id,action) VALUES($1,$2,'task.file')",[taskId,req.actor.memberId]);
          await alertTask(db,req.actor,taskId,'task.file');
        }
        await audit(db, req.actor, 'document.upload', row.id, { projectId, visibility, filename, size: fileBytes.length });
        return (await listDocuments(db, req.actor, { id: row.id }))[0];
      });
      return ok(created);
    } catch (err) {
      await unlink(targetPath).catch(() => {});
      throw err;
    }
  });

  app.get(prefix + '/:id/download', async (req, reply) => {
    requireAction(req.actor, 'document:view');
    const id = idOf((req.params as Body).id);
    const { rows: [doc] } = await pool.query<{
      id: string; filename: string; mime_type: string; sha256: string; storage_key: string;
    }>(
      `SELECT d.id, d.filename, d.mime_type, d.sha256, d.storage_key
       FROM documents d
       WHERE d.id = $4 AND ${canSeeDocument}`,
      [...accessArgs(req.actor), id]
    );
    if (!doc) fail(404, '文档不存在或无权下载');

    const filePath = join(uploadDir, basename(doc.storage_key));
    let bytes: Buffer;
    try {
      bytes = await readFile(filePath);
    } catch {
      fail(404, '附件文件不存在');
    }
    const actualHash = createHash('sha256').update(bytes).digest('hex');
    if (actualHash !== doc.sha256) fail(500, '文件校验失败，请联系管理员');

    const encoded = encodeURIComponent(doc.filename);
    reply
      .header('Content-Type', doc.mime_type || 'application/octet-stream')
      .header('Content-Disposition', `attachment; filename="download"; filename*=UTF-8''${encoded}`)
      .header('X-Content-Type-Options', 'nosniff')
      .header('Cache-Control', 'no-store');
    return reply.send(bytes);
  });

  app.delete(prefix + '/:id', async req => {
    const id = idOf((req.params as Body).id);
    return ok(await tx(pool, async db => {
      const row = (await listDocuments(db, req.actor, { id }))[0];
      if (!row) fail(404, '文档不存在或无权访问');
      if (!row.canDelete) fail(403, '没有删除此文档的权限');
      await db.query('UPDATE documents SET archived_at=now(), updated_at=now() WHERE id=$1', [id]);
      await audit(db, req.actor, 'document.archive', id, { title: row.title });
      return { id };
    }));
  });
}
