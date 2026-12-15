import type { Pool, PoolClient } from 'pg';

export interface Actor {
  id: string;
  memberId: string;
  username: string;
  name: string;
  departmentId: string | null;
  roleCode: string;
  actions: string[];
  menus: string[];
  scope: 'all' | 'department' | 'project' | 'self';
  csrfToken: string;
  mcpId?: string;
  mcpProjects?: string[] | null;
  mcpTools?: string[] | null;
  mcpApproval?: 'batch'|'all';
  mcpProject?: string;
  mcpOperation?: string;
  mcpScope?: 'read'|'write';
  mustChangePassword?: boolean;
}

declare module 'fastify' {
  interface FastifyRequest {
    actor: Actor;
  }
}

export class HttpError extends Error {
  constructor(readonly statusCode: number, message: string) { super(message); }
}

export function fail(status: number, message: string): never {
  throw new HttpError(status, message);
}

export function ok<T>(data: T, message = '成功') {
  return { code: 200, data, message };
}

export function requireAction(actor: Actor, action: string) {
  if (!actor.actions.includes(action)) fail(403, '没有执行此操作的权限');
}

export async function tx<T>(pool: Pool, work: (db: PoolClient) => Promise<T>): Promise<T> {
  const db = await pool.connect();
  let damaged = false;
  try {
    await db.query('BEGIN');
    const value = await work(db);
    await db.query('COMMIT');
    return value;
  } catch (error) {
    try { await db.query('ROLLBACK'); } catch { damaged = true; }
    throw error;
  } finally { db.release(damaged); }
}

export async function audit(db: Pool | PoolClient, actor: Actor | null, action: string, target: string, detail: unknown = {}) {
  await db.query(
    'INSERT INTO audit_events(account_id, action, target, detail) VALUES ($1,$2,$3,$4::jsonb)',
    [actor?.id ?? null, action, target, JSON.stringify(actor?.mcpId ? {...(detail as object),source:"mcp",tokenId:actor.mcpId,...(actor.mcpProject?{projectId:actor.mcpProject}:{})}:detail)]
  );
}

export function idOf(input: unknown, label='ID'): string {
  if (typeof input !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(input)) fail(400, label + '格式不正确');
  return input.toLowerCase();
}

export function asObject(input: unknown): Record<string,unknown> {
  if (!input || typeof input !== 'object' || Array.isArray(input)) fail(400, '请求内容必须为对象');
  return input as Record<string,unknown>;
}

export function dateOf(input: unknown): string {
  if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(input) || input.startsWith('0000') ||
      isNaN(Date.parse(input)) || new Date(input).toISOString().slice(0,10) !== input) fail(400, '请填写有效日期');
  return input;
}

export function minutesOf(hours: unknown, max=100000): number {
  if (typeof hours !== 'number' || !Number.isFinite(hours) || hours < 0 || hours > max) fail(400,'工时数值超出范围');
  return Math.round(hours * 60);
}
