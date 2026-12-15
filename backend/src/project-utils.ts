import type { Pool, PoolClient } from 'pg';
import { validateFields } from './identity.js';
import { type Actor, asObject, dateOf, fail, idOf, requireAction } from './platform.js';

export type DB = Pool | PoolClient;
export type Body = Record<string, unknown>;
export type ProjectLock = {
  id: string; manager_id: string; department_id: string | null; version: number;
  code: string; name: string; description: string; priority: string; status: string;
  start_date: string | null; end_date: string | null; custom_fields: Body; budget: string;
};
export const priorities = ['high','medium','low'] as const;

// $1, $2, $3 are always the authenticated member, scope and department.
// Every aggregate and detail query applies the same filters before returning rows.
export const accessArgs = (actor: Actor) => [actor.memberId, actor.scope, actor.departmentId];
export const canSeeProject = `p.archived_at IS NULL AND (
  $2::text='all' OR
  ($2='department' AND p.department_id=$3::uuid) OR
  ($2 IN ('project','self') AND EXISTS (
    SELECT 1 FROM project_members access WHERE access.project_id=p.id AND access.member_id=$1::uuid
  )))`;
export const canSeeTask = `t.archived_at IS NULL AND ($2::text <> 'self'
  OR t.assignee_id=$1::uuid OR EXISTS (
    SELECT 1 FROM task_participants visible WHERE visible.task_id=t.id AND visible.member_id=$1::uuid
  ))`;

export function canManage(actor: Actor, managerId: string) {
  return actor.scope === 'all' || actor.memberId === managerId;
}

export async function getProject(db: DB, actor: Actor, projectId: string, lock = false): Promise<ProjectLock> {
  requireAction(actor, 'project:view');
  const args = [...accessArgs(actor), idOf(projectId)];
  const sql = 'SELECT p.* FROM projects p WHERE p.id=$4 AND ' + canSeeProject;
  // Serializes all member changes, parent/dependency edits and archival for one project.
  // Re-read membership after waiting for any concurrent removal to commit.
  if (lock) {
    const locked = await db.query(sql + ' FOR UPDATE OF p', args);
    if (!locked.rowCount) fail(404,'项目不存在或无权访问');
  }
  const project = (await db.query<ProjectLock>(sql, args)).rows[0];
  if (!project) fail(404,'项目不存在或无权访问');
  return project;
}

export function checkManager(actor: Actor, p: ProjectLock, action = 'project:edit') {
  requireAction(actor, action);
  if (!canManage(actor,p.manager_id)) fail(403,'请由项目负责人维护此项目');
}

export function checkVersion(input: Body, row: {version: number}): void {
  if (!Number.isInteger(input.version)) fail(400,'请提供当前记录的版本号');
  if (input.version !== row.version) fail(409,'记录已更新，请刷新后再试');
}

export function text(value: unknown, label: string, max = 200, required = true): string {
  if (typeof value !== 'string' || value.includes('\0') || (required && !value.trim()) || value.length > max)
    fail(400, label + '内容无效或超出长度限制');
  return value.trim();
}

export function option<T extends string>(value: unknown, options: readonly T[]): T {
  if (typeof value !== 'string' || !options.includes(value as T)) fail(400,'不支持的状态或选项');
  return value as T;
}

export function readId(value: unknown): string | null {
  return value == null || value === '' ? null : idOf(value);
}

export function idsOf(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 500) fail(400,'请提供有效的 ID 数组，最多 500 条');
  return [...new Set(value.map(v => idOf(v)))];
}

export function date(value: unknown): string | null {
  return value == null || value === '' ? null : dateOf(value);
}

export function range(input: Body, row?: Body) {
  const start = date(input.startDate === undefined ? row?.start_date : input.startDate);
  const end = date(input.endDate === undefined ? row?.end_date : input.endDate);
  if (start && end && end < start) fail(400,'截止日期不能早于开始日期');
  return { start, end };
}

export async function fields(db: DB, type: string, input: Body, previous?: Body) {
  if (input.customFields === undefined && previous) return previous;
  const values = { ...previous, ...asObject(input.customFields === undefined ? {} : input.customFields) };
  await validateFields(db, type, values, previous);
  return values;
}

export async function activeMembers(db: PoolClient, ids: string[], projectId?: string): Promise<void> {
  const unique = [...new Set(ids)].sort();
  if (!unique.length) return;
  const result = await db.query(`
    SELECT m.id FROM members m
    WHERE m.id=ANY($1::uuid[]) AND m.status='active'
      AND ($2::uuid IS NULL OR EXISTS (
        SELECT 1 FROM project_members pm WHERE pm.project_id=$2 AND pm.member_id=m.id
      ))
    ORDER BY m.id FOR SHARE OF m`, [unique,projectId ?? null]);
  if (result.rowCount !== unique.length) {
    fail(400,projectId ? '负责人或参与人必须是当前项目的在职成员' : '成员不存在或已离职');
  }
}
