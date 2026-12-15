import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, dateOf, fail, idOf, ok, requireAction, tx } from './platform.js';

type DB = Pool | PoolClient;
type Body = Record<string,unknown>;
type AccountOps = {
  insertAccount(db: PoolClient, memberId: string, input: Body): Promise<string>;
  hashPassword(password: unknown): Promise<string>;
};
const prefix = '/api/v1';
const paramId = (req: FastifyRequest) => idOf(asObject(req.params).id);
const optionalId = (value: unknown) => value == null || value === '' ? null : idOf(value);
const scopes = ['all','department','project','self'];

function text(value: unknown, label: string, max = 100, required = true) {
  if (typeof value !== 'string' || (required && !value.trim()) || value.length > max || value.includes('\0')) {
    fail(400, label+'内容无效或超出长度限制');
  }
  return value.trim();
}

function key(value: unknown) {
  if (typeof value !== 'string' || !/^[a-zA-Z][a-zA-Z0-9_.-]{0,79}$/.test(value) ||
      ['constructor','prototype','__proto__'].includes(value)) fail(400,'标识需以字母开头，可含数字、点、下划线、短横线');
  return value;
}

function array(value: unknown, max=200): unknown[] {
  if (!Array.isArray(value) || value.length > max) fail(400,'列表内容无效或条目过多');
  return value;
}

function boolean(value: unknown, defaultValue:boolean) {
  if (value === undefined) return defaultValue;
  if (typeof value !== 'boolean') fail(400,'开关值无效');
  return value;
}

interface Field {
  objectType: string;
  key: string;
  label: string;
  type: string;
  required: boolean;
  enabled: boolean;
  options: string[];
}

async function readFields(db: DB, objectType: string | null = null) {
  return (await db.query<Field>(`
    SELECT object_type AS "objectType",key,label,type,required,enabled,options
    FROM field_definitions WHERE ($1::text IS NULL OR object_type=$1) ORDER BY sort_order,key`,[objectType])).rows;
}

export async function validateFields(db: DB, objectType: string, fields: unknown, previous: Body = {}): Promise<void> {
  const input = asObject(fields);
  // A definition must remain valid until the record is saved in this transaction.
  await db.query('SELECT id FROM settings WHERE id=1 FOR SHARE');
  const definitions = await readFields(db,objectType);
  if (Object.keys(input).some(k => !definitions.some(def => def.key===k))) fail(400,'存在未定义的自定义字段');
  for (const def of definitions) {
    if (!def.enabled) {
      if (Object.hasOwn(input,def.key) && (!Object.hasOwn(previous,def.key) || previous[def.key] !== input[def.key])) {
        fail(400,def.label+'已停用，不能修改');
      }
      continue;
    }
    const value = Object.hasOwn(input,def.key) ? input[def.key] : null;
    if (value == null || (typeof value==='string' && !value.trim())) {
      if (def.required) fail(400,'请填写'+def.label);
      if (value != null && value !== '') fail(400,def.label+'不能为空白字符');
      continue;
    }
    if (def.type==='date') dateOf(value);
    else if (def.type==='number' ? !Number.isFinite(value)
      : def.type==='checkbox' ? typeof value !== 'boolean'
      : def.type==='select' ? typeof value !== 'string' || !def.options.includes(value)
      : typeof value !== 'string' || value.length > (def.type==='textarea' ? 10000 : 500)) {
      fail(400,def.label+'的值无效');
    }
  }
}

export async function publicConfig(db: DB) {
  const {rows:[settings]} = await db.query(`SELECT workspace_name AS "workspaceName",version,
    (SELECT jsonb_object_agg(key,name) FROM menus WHERE enabled) AS "menuLabels"
    FROM settings WHERE id=1`);
  const items = await db.query(`SELECT dictionary_key AS name,jsonb_agg(jsonb_build_object(
    'label',label,'value',value,'tone',tone,'color',color,'enabled',enabled) ORDER BY sort_order) AS items
    FROM dictionary_items GROUP BY dictionary_key`);
  const dictionaries = Object.fromEntries(items.rows.map(row => [row.name,row.items]));
  return {settings:{workspaceName:settings.workspaceName}, version:settings.version, menuLabels:settings.menuLabels,
    dictionaries, customFields:await readFields(db)};
}

const roleSQL = `SELECT r.code,r.name,r.data_scope AS "dataScope",r.built_in AS "builtIn",
  ARRAY(SELECT permission_key FROM role_permissions WHERE role_code=r.code ORDER BY 1) AS actions,
  ARRAY(SELECT menu_key FROM role_menus WHERE role_code=r.code ORDER BY 1) AS menus FROM roles r`;

async function adminConfig(db: DB) {
  const base = await publicConfig(db);
  const roles = (await db.query(roleSQL+' ORDER BY r.built_in DESC,r.code')).rows;
  const menus = (await db.query('SELECT key,name,sort_order AS "sortOrder",enabled FROM menus ORDER BY sort_order,key')).rows;
  const permissions = (await db.query('SELECT key,name FROM permissions ORDER BY key')).rows;
  return {...base,roles,menus,permissions};
}

async function saveMenus(db: PoolClient, value: unknown) {
  const seen = new Set<string>();
  for (const item of array(value)) {
    const m = asObject(item);
    const menu = key(m.key);
    if (seen.has(menu)) fail(400,'菜单重复');
    seen.add(menu);
    const enabled = boolean(m.enabled,true);
    if (!enabled && ['admin-center','dashboard'].includes(menu)) fail(400,'管理中心和总览不能停用');
    if (m.sortOrder != null && !Number.isInteger(m.sortOrder)) fail(400,'菜单排序需为整数');
    const result = await db.query(`UPDATE menus SET name=coalesce($2,name),enabled=$3,sort_order=coalesce($4,sort_order)
      WHERE key=$1`, [menu,m.name==null ? null : text(m.name,'菜单名'),enabled,m.sortOrder ?? null]);
    if (!result.rowCount) fail(400,'未注册的菜单');
  }
}

async function saveDictionaries(db: PoolClient, value: unknown) {
  const groups = Object.entries(asObject(value));
  if (groups.length>100) fail(400,'字典分组过多');
  for (const [name, entries] of groups) {
    await db.query('DELETE FROM dictionary_items WHERE dictionary_key=$1',[key(name)]);
    for (const [i,item] of array(entries).entries()) {
      const row = asObject(item);
      const tone = row.tone || 'default';
      const color = row.color || '';
      if (typeof tone !== 'string' || !/^[a-z-]{1,24}$/.test(tone) ||
          typeof color !== 'string' || (color && !/^#[0-9a-f]{6}$/i.test(color))) fail(400,'字典样式无效');
      await db.query(`INSERT INTO dictionary_items(dictionary_key,value,label,tone,color,enabled,sort_order)
        VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [name,text(row.value,'字典值'),text(row.label,'字典标签'),tone,color,boolean(row.enabled,true),i]);
    }
  }
}

async function saveFields(db: PoolClient, value: unknown) {
  const previous = await readFields(db);
  const fields = array(value).map(item => {
    const f = asObject(item);
    const objectType = key(f.objectType);
    const type = key(f.type);
    if (!['task','project','document','requirement','test'].includes(objectType) ||
        !['text','textarea','date','number','checkbox','select'].includes(type)) fail(400,'字段类型无效');
    const options = [...new Set(array(f.options ?? []).map(v => text(v,'字段选项')))];
    if (type==='select' && !options.length) fail(400,'请选择至少一个选项');
    return {objectType,type,key:key(f.key),label:text(f.label,'字段标签'),required:boolean(f.required,false),
      enabled:boolean(f.enabled,true),options};
  });
  // Avoid leaving stored JSON values without their original type and key.
  for (const prior of previous.filter(f => ['project','task'].includes(f.objectType))) {
    const next = fields.find(f => f.objectType===prior.objectType && f.key===prior.key);
    if (next && next.type===prior.type && (prior.type!=='select' || prior.options.every(v=>next.options.includes(v)))) continue;
    const table = prior.objectType==='project' ? 'projects' : 'tasks';
    if ((await db.query('SELECT 1 FROM '+table+' WHERE custom_fields ? $1 LIMIT 1',[prior.key])).rowCount) {
      fail(409,prior.label+'已有记录，请停用该字段并保留原有类型和选项');
    }
  }
  await db.query('DELETE FROM field_definitions');
  for (const [i,f] of fields.entries()) {
    await db.query(`INSERT INTO field_definitions(object_type,key,label,type,enabled,required,options,sort_order)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [f.objectType,f.key,f.label,f.type,f.enabled,f.required,f.options,i]);
  }
}

async function saveConfig(db: PoolClient, actor: Actor, body: Body) {
  const sections:Record<string,string> = {
    settings:'admin:config', menus:'admin:menus',dictionaries:'admin:dicts', customFields:'admin:config'
  };
  const changed = Object.keys(body).filter(k=>k!=='version');
  if (!changed.length || changed.some(k=>!Object.hasOwn(sections,k))) fail(400,'请选择要修改的配置分区');
  changed.forEach(k=>requireAction(actor,sections[k]));
  if (!Number.isInteger(body.version)) fail(400,'请提供当前配置版本');
  const workspaceName = body.settings === undefined ? null : text(asObject(body.settings).workspaceName,'工作区名称');
  const updated = await db.query(`UPDATE settings SET workspace_name=coalesce($2,workspace_name),version=version+1
    WHERE id=1 AND version=$1`, [body.version,workspaceName]);
  if (!updated.rowCount) fail(409,'配置已更新，请刷新后重试');
  if (body.menus !== undefined) await saveMenus(db,body.menus);
  if (body.dictionaries !== undefined) await saveDictionaries(db,body.dictionaries);
  if (body.customFields !== undefined) await saveFields(db,body.customFields);
  await audit(db,actor,'config.update','settings',{changed});
  return adminConfig(db);
}

function canGrant(actor: Actor, role: {code:string,dataScope:string,actions:string[]}) {
  if (actor.roleCode==='admin') return;
  if (role.code==='admin' || (actor.scope!=='all' && ![actor.scope,'self'].includes(role.dataScope)) ||
      role.actions.some(action => !actor.actions.includes(action))) {
    fail(403,'不能管理超出本人授权范围的角色或账号');
  }
}

async function checkedRole(db: PoolClient, actor: Actor, code: unknown) {
  const {rows:[role]} = await db.query(roleSQL+' WHERE code=$1 FOR SHARE',[key(code)]);
  if (!role) fail(400,'请选择有效角色');
  canGrant(actor,role);
  return role;
}

async function editRole(db: PoolClient, actor: Actor, id: string | null, body: Body) {
  requireAction(actor,'admin:roles');
  const code = id || key(body.code || 'role-'+randomUUID());
  if (code==='admin' || code===actor.roleCode) fail(403,'不允许修改系统管理员或本人角色');
  const old = id ? await checkedRole(db,actor,id) : undefined;
  const name = text(body.name ?? old?.name,'角色名');
  const scope = text(body.dataScope ?? old?.dataScope ?? 'self','数据范围');
  if (!scopes.includes(scope)) fail(400,'数据范围无效');
  const actions = [...new Set(array(body.actions ?? old?.actions ?? []).map(v=>text(v,'权限')))];
  const menus = [...new Set(array(body.menus ?? old?.menus ?? []).map(key))];
  canGrant(actor,{code,dataScope:scope,actions});
  if (id) {
    await db.query('UPDATE roles SET name=$2,data_scope=$3 WHERE code=$1',[code,name,scope]);
    await db.query('DELETE FROM role_permissions WHERE role_code=$1',[code]);
    await db.query('DELETE FROM role_menus WHERE role_code=$1',[code]);
  } else {
    await db.query('INSERT INTO roles(code,name,data_scope) VALUES ($1,$2,$3)',[code,name,scope]);
  }
  await db.query('INSERT INTO role_permissions(role_code,permission_key) SELECT $1,unnest($2::text[])',[code,actions]);
  await db.query('INSERT INTO role_menus(role_code,menu_key) SELECT $1,unnest($2::text[])',[code,menus]);
  await audit(db,actor,id?'role.update':'role.create',code,{scope,actions,menus});
  return (await db.query(roleSQL+' WHERE code=$1',[code])).rows[0];
}

const departmentSQL = 'SELECT id,name,parent_id AS "parentId" FROM departments';
async function department(db: PoolClient, actor: Actor, id: string | null, body: Body) {
  requireAction(actor,'department:manage');
  // Serialize concurrent tree moves so two valid changes cannot create a cycle together.
  await db.query('LOCK TABLE departments IN SHARE ROW EXCLUSIVE MODE');
  const old = id && (await db.query(departmentSQL+' WHERE id=$1',[id])).rows[0];
  if (id && !old) fail(404,'未找到部门');
  const name = text(body.name ?? old?.name,'部门名称');
  const parent = optionalId(body.parentId === undefined ? old?.parentId : body.parentId);
  if (id && parent && (await db.query(`WITH RECURSIVE ancestors AS (
    SELECT id,parent_id FROM departments WHERE id=$1
    UNION ALL SELECT d.id,d.parent_id FROM departments d JOIN ancestors a ON a.parent_id=d.id
  ) SELECT 1 FROM ancestors WHERE id=$2`,[parent,id])).rowCount) fail(409,'不能将部门移入自身或子部门');
  const {rows:[result]} = id
    ? await db.query('UPDATE departments SET name=$2,parent_id=$3 WHERE id=$1 RETURNING id',[id,name,parent])
    : await db.query('INSERT INTO departments(name,parent_id) VALUES ($1,$2) RETURNING id',[name,parent]);
  await audit(db,actor,id?'department.update':'department.create',result.id);
  return {id:result.id,name,parentId:parent};
}

function membersSQL(actor: Actor) {
  const showAccounts = actor.actions.includes('admin:users');
  const full = showAccounts || actor.actions.includes('member:edit');
  return `SELECT m.id,m.name,m.department_id AS "departmentId",d.name AS "departmentName",m.status,
      m.job_title AS "jobTitle",m.level,m.created_at AS "createdAt",m.left_at AS "leftAt"
      ${full ? ',m.email' : ''}
      ${showAccounts ? ',a.id AS "accountId",a.username,a.enabled,r.code AS "roleCode",r.name AS "roleName"' : ''}
    FROM members m LEFT JOIN departments d ON d.id=m.department_id
    ${showAccounts ? 'LEFT JOIN accounts a ON a.member_id=m.id LEFT JOIN account_roles ar ON ar.account_id=a.id LEFT JOIN roles r ON r.code=ar.role_code' : ''}`;
}

const accountSQL = `SELECT a.id,a.member_id AS "memberId",a.username,a.enabled,a.must_change_password AS "mustChangePassword",
  ar.role_code AS "roleCode",r.name AS "roleName",m.name,m.status,m.department_id AS "departmentId",d.name AS "departmentName"
  FROM accounts a JOIN members m ON m.id=a.member_id JOIN account_roles ar ON ar.account_id=a.id
  JOIN roles r ON r.code=ar.role_code LEFT JOIN departments d ON d.id=m.department_id`;

async function provision(db: PoolClient, actor: Actor, memberId: string, body: Body, ops: AccountOps) {
  requireAction(actor,'admin:users');
  await checkedRole(db,actor,body.roleCode ?? 'member');
  if (!(await db.query("SELECT 1 FROM members WHERE id=$1 AND status='active' FOR UPDATE",[memberId])).rowCount) {
    fail(400,'仅在职成员可开通账号');
  }
  const id = await ops.insertAccount(db,memberId,body);
  await audit(db,actor,'account.create',id,{memberId,roleCode:body.roleCode ?? 'member'});
  return (await db.query(accountSQL+' WHERE a.id=$1',[id])).rows[0];
}

async function member(db: PoolClient, actor: Actor, id: string | null, body: Body, ops: AccountOps) {
  requireAction(actor,id?'member:edit':'member:create');
  const old = id && (await db.query("SELECT * FROM members WHERE id=$1 AND status='active' FOR UPDATE",[id])).rows[0];
  if (id && !old) fail(404,'未找到在职成员');
  const name = text(body.name ?? old?.name,'姓名');
  const email = text(body.email ?? old?.email ?? '','邮箱',254,false);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400,'邮箱格式不正确');
  const dept = optionalId(body.departmentId === undefined ? old?.department_id : body.departmentId);
  const args = [name,email,dept,text(body.jobTitle ?? body.role ?? old?.job_title ?? '','岗位',100,false),
    text(body.level ?? old?.level ?? '','职级',80,false)];
  const {rows:[row]} = id
    ? await db.query(`UPDATE members SET name=$1,email=$2,department_id=$3,job_title=$4,level=$5,updated_at=now()
        WHERE id=$6 RETURNING id`,[...args,id])
    : await db.query('INSERT INTO members(name,email,department_id,job_title,level) VALUES ($1,$2,$3,$4,$5) RETURNING id',args);
  if (!id && (body.username || body.password)) await provision(db,actor,row.id,body,ops);
  await audit(db,actor,id?'member.update':'member.create',row.id);
  return (await db.query(membersSQL(actor)+' WHERE m.id=$1',[row.id])).rows[0];
}

// A second administrator may have revoked this operator's session after the request started.
// Check the invariant under the same transaction lock for role changes, disable and offboard.
async function requireRemainingAdmin(db: PoolClient) {
  const admins = await db.query(`SELECT 1 FROM accounts a JOIN account_roles r ON r.account_id=a.id
    JOIN members m ON m.id=a.member_id WHERE a.enabled AND r.role_code='admin' AND m.status='active' LIMIT 1`);
  if (!admins.rowCount) fail(409,'至少需要一位在职且已启用的系统管理员');
}

async function editAccount(db: PoolClient, actor: Actor, id: string, body: Body, ops: AccountOps, reset=false) {
  requireAction(actor,'admin:users');
  await db.query('SELECT pg_advisory_xact_lock(719453092)');
  const {rows:[old]} = await db.query(accountSQL+' WHERE a.id=$1 FOR UPDATE OF a',[id]);
  if (!old) fail(404,'账号不存在');
  await checkedRole(db,actor,old.roleCode);
  if (reset) {
    if (id===actor.id) fail(400,'请在个人设置中修改自己的密码');
    const hash = await ops.hashPassword(body.password);
    await db.query('UPDATE accounts SET password_hash=$2,must_change_password=true WHERE id=$1',[id,hash]);
    await audit(db,actor,'account.reset-password',id);
  } else {
    const enabled = boolean(body.enabled,old.enabled);
    const roleCode = body.roleCode ?? old.roleCode;
    if (enabled && old.status!=='active') fail(409,'离职成员不能启用账号');
    if (id===actor.id && (!enabled || roleCode!==old.roleCode)) fail(409,'不能停用自己或修改自己的角色');
    await checkedRole(db,actor,roleCode);
    await db.query('UPDATE accounts SET enabled=$2 WHERE id=$1',[id,enabled]);
    await db.query('UPDATE account_roles SET role_code=$2 WHERE account_id=$1',[id,roleCode]);
    if (old.roleCode==='admin') await requireRemainingAdmin(db);
    await audit(db,actor,'account.update',id,{enabled,roleCode});
  }
  if (reset || body.enabled === false || (body.roleCode && body.roleCode!==old.roleCode)) {
    await db.query('DELETE FROM sessions WHERE account_id=$1',[id]);
  }
  return (await db.query(accountSQL+' WHERE a.id=$1',[id])).rows[0];
}

const activeTasks = `t.archived_at IS NULL AND p.archived_at IS NULL AND t.status<>'completed'
  AND (t.assignee_id=$1 OR EXISTS(SELECT 1 FROM task_participants u WHERE u.task_id=t.id AND u.member_id=$1))`;
const activeAffairs = `a.status<>'done' AND (a.assignee_id=$1 OR EXISTS(
  SELECT 1 FROM affair_participants u WHERE u.affair_id=a.id AND u.member_id=$1))`;
const activeMilestones = "m.owner_id=$1 AND m.status<>'completed' AND p.archived_at IS NULL";

// Use the same definition of open work when previewing, transferring and
// removing a member from a project. $1 always identifies the departing member.
export const activeSpecialistWork = `
  SELECT a.project_id,a.id,'qaPlans' AS kind,NULL::uuid AS tender_id
    FROM qa_plans a WHERE a.owner_id=$1 AND NOT a.closed
  UNION ALL
  SELECT a.project_id,d.id,'qaDefects',NULL::uuid
    FROM qa_defects d JOIN qa_runs r ON r.id=d.run_id
    JOIN qa_cases c ON c.id=r.case_id JOIN qa_plans a ON a.id=c.plan_id
    WHERE d.assignee_id=$1 AND d.status<>'closed'
  UNION ALL
  SELECT b.project_id,b.id,'tenders',b.id FROM tenders b
    WHERE b.owner_id=$1 AND b.archived_at IS NULL AND b.status NOT IN ('won','lost','void')
  UNION ALL
  SELECT b.project_id,w.id,'tenderTasks',b.id FROM tender_tasks w JOIN tenders b ON b.id=w.tender_id
    WHERE w.assignee_id=$1 AND w.status<>'done' AND b.archived_at IS NULL AND b.status NOT IN ('won','lost','void')`;
const openWork = `SELECT w.* FROM (${activeSpecialistWork}) w
  JOIN projects p ON p.id=w.project_id WHERE p.archived_at IS NULL`;
const affectedProjects = `SELECT id FROM projects WHERE manager_id=$1 AND archived_at IS NULL
  UNION SELECT p.id FROM tasks t JOIN projects p ON p.id=t.project_id WHERE ${activeTasks}
  UNION SELECT p.id FROM milestones m JOIN projects p ON p.id=m.project_id WHERE ${activeMilestones}
  UNION SELECT project_id FROM (${openWork}) w`;

async function preview(db:DB, actor:Actor, id:string) {
  requireAction(actor,'member:delete');
  const {rows:[counts]} = await db.query(`SELECT
    (SELECT count(*)::int FROM projects WHERE manager_id=$1 AND archived_at IS NULL) AS projects,
    (SELECT count(*)::int FROM tasks t JOIN projects p ON p.id=t.project_id WHERE ${activeTasks}) AS tasks,
    (SELECT count(*)::int FROM milestones m JOIN projects p ON p.id=m.project_id WHERE ${activeMilestones}) AS milestones,
    (SELECT count(*)::int FROM affairs a WHERE ${activeAffairs}) AS affairs,
    (SELECT jsonb_object_agg(kind,total) FROM
      (SELECT kind,count(*)::int total FROM (${openWork}) w GROUP BY kind) q) AS extra
    FROM members WHERE id=$1 AND status='active'`,[id]);
  if (!counts) fail(404,'未找到在职成员');
  // Keep the original response shape for members without specialist work.
  const {extra,...base}=counts;
  return {...base,...extra};
}

async function transferSpecialistWork(db:PoolClient,actor:Actor,id:string,successor:string){
  // A tender is versioned as a whole, including changes to its work items.
  // Update it only once even when both its owner and some assignees change.
  await db.query(`WITH work AS MATERIALIZED (${openWork}),
    plans AS (
      UPDATE qa_plans SET owner_id=$2 WHERE id IN (SELECT id FROM work WHERE kind='qaPlans')
    ), defects AS (
      UPDATE qa_defects SET assignee_id=$2,version=version+1
        WHERE id IN (SELECT id FROM work WHERE kind='qaDefects') RETURNING id
    ), assignments AS (
      UPDATE tender_tasks SET assignee_id=$2,version=version+1
        WHERE id IN (SELECT id FROM work WHERE kind='tenderTasks')
    ), bids AS (
      UPDATE tenders SET owner_id=CASE WHEN owner_id=$1 THEN $2 ELSE owner_id END,
        version=version+1,updated_at=now() WHERE id IN (SELECT tender_id FROM work WHERE tender_id IS NOT NULL)
    )
    INSERT INTO qa_changes(defect_id,actor_id,action,note)
      SELECT d.id,$3,'离职移交',old.name||' → '||next.name
      FROM defects d JOIN members old ON old.id=$1 JOIN members next ON next.id=$2`,[id,successor,actor.memberId]);
}

// Transfer only open work. Closed tasks and time entries keep their original attribution.
async function offboard(db: PoolClient, actor: Actor, id: string, successor: string | null) {
  requireAction(actor,'member:delete');
  if (actor.memberId===id || successor===id) fail(409,'不能办理本人离职或移交给本人');
  await db.query('SELECT pg_advisory_xact_lock(719453092)');
  const ids = successor ? [id,successor] : [id];
  const locked = await db.query(`SELECT id FROM members WHERE id=ANY($1) AND status='active' ORDER BY id FOR UPDATE`,[ids]);
  if (locked.rowCount!==ids.length) fail(409,'离职人及交接人必须在职');
  const {rows:[account]} = await db.query(accountSQL+' WHERE m.id=$1 FOR UPDATE OF a',[id]);
  if (account) await checkedRole(db,actor,account.roleCode);
  // Assignment writers take the project lock before checking active members.
  // Fail fast on contention instead of waiting in the opposite lock order.
  const lockedProjects = await db.query(`SELECT id FROM projects WHERE id IN (${affectedProjects})
    ORDER BY id FOR UPDATE NOWAIT`,[id]);
  await db.query(`SELECT a.id FROM affairs a WHERE ${activeAffairs} FOR UPDATE NOWAIT`,[id]);
  const counts = await preview(db,actor,id);
  if (Object.values(counts).some(Boolean)) {
    if (!successor) fail(409,'请先指定负责未完成事项的交接人');
    const args = [id,successor];
    await db.query(`INSERT INTO project_members(project_id,member_id)
      SELECT unnest($1::uuid[]),$2 ON CONFLICT DO NOTHING`,[lockedProjects.rows.map(p=>p.id),successor]);
    await transferSpecialistWork(db,actor,id,successor);
    await db.query(`UPDATE projects SET manager_id=$2,version=version+1,updated_at=now()
      WHERE manager_id=$1 AND archived_at IS NULL`,args);
    await db.query(`UPDATE milestones m SET owner_id=$2,version=m.version+1,updated_at=now()
      FROM projects p WHERE p.id=m.project_id AND ${activeMilestones}`,args);
    const tasks = (await db.query(`UPDATE tasks t SET assignee_id=CASE WHEN t.assignee_id=$1 THEN $2 ELSE t.assignee_id END,
      version=t.version+1,updated_at=now() FROM projects p WHERE p.id=t.project_id AND ${activeTasks} RETURNING t.id`,args))
      .rows.map(r=>r.id);
    await db.query(`INSERT INTO task_events(task_id,actor_id,action,detail)
      SELECT unnest($1::uuid[]),$2,'offboard',$3::jsonb`,[tasks,actor.memberId,JSON.stringify({from:id,to:successor})]);
    await db.query(`WITH removed AS (DELETE FROM task_participants WHERE task_id=ANY($3) AND member_id=$1 RETURNING task_id)
      INSERT INTO task_participants SELECT t.id,$2 FROM removed JOIN tasks t ON t.id=removed.task_id
      WHERE t.assignee_id IS DISTINCT FROM $2 ON CONFLICT DO NOTHING`,[...args,tasks]);
    const affairs = (await db.query(`UPDATE affairs a SET assignee_id=CASE WHEN a.assignee_id=$1 THEN $2 ELSE a.assignee_id END,
      version=version+1,updated_at=now() WHERE ${activeAffairs} RETURNING a.id`,args)).rows.map(r=>r.id);
    await db.query(`WITH removed AS (DELETE FROM affair_participants WHERE affair_id=ANY($3) AND member_id=$1 RETURNING affair_id)
      INSERT INTO affair_participants SELECT a.id,$2 FROM removed JOIN affairs a ON a.id=removed.affair_id
      WHERE a.assignee_id<>$2 ON CONFLICT DO NOTHING`,[...args,affairs]);
  }
  await db.query("UPDATE members SET status='left',left_at=now(),updated_at=now() WHERE id=$1",[id]);
  if (account) {
    await db.query('UPDATE accounts SET enabled=false WHERE id=$1',[account.id]);
    if (account.roleCode==='admin') await requireRemainingAdmin(db);
    await db.query('DELETE FROM sessions WHERE account_id=$1',[account.id]);
  }
  await audit(db,actor,'member.offboard',id,{successor,...counts});
  return counts;
}

export async function registerAdmin(app:FastifyInstance,pool:Pool,ops:AccountOps) {
  app.get(prefix+'/departments',async () => ok((await pool.query(departmentSQL+' ORDER BY name')).rows));
  app.post(prefix+'/departments',async req => ok(await tx(pool,db=>department(db,req.actor,null,asObject(req.body)))));
  app.patch(prefix+'/departments/:id',async req => ok(await tx(pool,db=>department(db,req.actor,paramId(req),asObject(req.body)))));

  app.get(prefix+'/team/members',async req => ok((await pool.query(membersSQL(req.actor)+' ORDER BY m.created_at,m.id')).rows));
  app.post(prefix+'/team/members',async req => ok(await tx(pool,db=>member(db,req.actor,null,asObject(req.body),ops))));
  app.route({method:['PATCH','PUT'],url:prefix+'/team/members/:id',handler:async req =>
    ok(await tx(pool,db=>member(db,req.actor,paramId(req),asObject(req.body),ops)))});
  app.get(prefix+'/team/members/:id/offboarding-preview',async req => ok(await preview(pool,req.actor,paramId(req))));
  app.post(prefix+'/team/members/:id/offboard',async req =>
    ok(await tx(pool,db=>offboard(db,req.actor,paramId(req),optionalId(asObject(req.body??{}).successorId)))));

  app.get(prefix+'/accounts',async req => {
    requireAction(req.actor,'admin:users');
    return ok((await pool.query(accountSQL+' ORDER BY a.created_at,a.id')).rows);
  });
  app.post(prefix+'/accounts',async req => {
    const input = asObject(req.body);
    return ok(await tx(pool,db=>provision(db,req.actor,idOf(input.memberId),input,ops)));
  });
  app.patch(prefix+'/accounts/:id',async req =>
    ok(await tx(pool,db=>editAccount(db,req.actor,paramId(req),asObject(req.body),ops))));
  app.post(prefix+'/accounts/:id/reset-password',async req =>
    ok(await tx(pool,db=>editAccount(db,req.actor,paramId(req),asObject(req.body),ops,true))));

  app.get(prefix+'/roles',async req => {
    const full = req.actor.actions.some(v=>v==='admin:roles' || v==='admin:users');
    return ok((await pool.query((full ? roleSQL : 'SELECT code,name FROM roles r')+' ORDER BY r.built_in DESC,r.code')).rows);
  });
  app.post(prefix+'/roles',async req => ok(await tx(pool,db=>editRole(db,req.actor,null,asObject(req.body)))));
  app.patch(prefix+'/roles/:code',async req =>
    ok(await tx(pool,db=>editRole(db,req.actor,key(asObject(req.params).code),asObject(req.body)))));
  app.get(prefix+'/admin/config',async req => {
    requireAction(req.actor,'admin:access');
    return ok(await adminConfig(pool));
  });
  app.put(prefix+'/admin/config',async req => {
    requireAction(req.actor,'admin:access');
    return ok(await tx(pool,db=>saveConfig(db,req.actor,asObject(req.body))));
  });
  app.get(prefix+'/admin/audit',async req => {
    requireAction(req.actor,'admin:audit');
    const q = asObject(req.query);
    const limit = Number(q.limit ?? 50);
    const offset = Number(q.offset ?? 0);
    if (!Number.isSafeInteger(limit) || limit<1 || limit>200 || !Number.isSafeInteger(offset) || offset<0) fail(400,'分页参数无效');
    return ok((await pool.query(`SELECT e.id,e.created_at AS at,m.name AS "actorName",e.account_id AS "actorId",e.action,e.target,e.detail
        FROM audit_events e LEFT JOIN accounts a ON a.id=e.account_id LEFT JOIN members m ON m.id=a.member_id
        ORDER BY e.id DESC LIMIT $1 OFFSET $2`,[limit,offset])).rows);
  });
}
