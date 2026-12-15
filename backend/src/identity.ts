import { permitted,registerMcp } from './mcp.js';
import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { Pool, PoolClient } from 'pg';
import { type Actor, asObject, audit, fail, ok, tx } from './platform.js';
import { publicConfig, registerAdmin } from './admin.js';

export { validateFields } from './admin.js';

const prefix = '/api/v1';
const cookieName = 'workspace_session';
const lifetime = 12 * 3600;
const random = () => randomBytes(32).toString('base64url');
const digest = (token: string) => createHash('sha256').update(token).digest('hex');

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, {N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024},
      (err, result) => err ? reject(err) : resolve(result));
  });
}

async function hashPassword(password: unknown): Promise<string> {
  if (typeof password !== 'string' || password.trim().length < 8 || password.length > 128) {
    fail(400, '密码需要 8 至 128 个字符');
  }
  const salt = random();
  return ['scrypt-v1',salt,(await derive(password, salt)).toString('hex')].join('$');
}

async function matches(password: unknown, stored: string | undefined): Promise<boolean> {
  const [format, salt, hash] = (stored || '').split('$');
  // Keep the expensive part of verification on the missing-account path as well.
  const result = await derive(typeof password === 'string' && password.length <= 128 ? password : '', salt || random());
  return format === 'scrypt-v1' && hash?.length === 128 && timingSafeEqual(result, Buffer.from(hash, 'hex'));
}

function usernameOf(value: unknown): string {
  if (typeof value !== 'string' || !/^[^\s\p{C}]{2,64}$/u.test(value.trim())) {
    fail(400, '账号需为 2 至 64 个字符，不能包含空格');
  }
  return value.trim();
}

export async function insertAccount(db: PoolClient, memberId: string, input: Record<string,unknown>) {
  const username = usernameOf(input.username);
  const hash = await hashPassword(input.password);
  const role = input.roleCode ?? 'member';
  if (typeof role !== 'string' || !(await db.query('SELECT 1 FROM roles WHERE code=$1', [role])).rowCount) {
    fail(400, '请选择有效角色');
  }
  if (input.mustChangePassword !== undefined && typeof input.mustChangePassword !== 'boolean') {
    fail(400, '首次改密开关无效');
  }
  const {rows:[account]} = await db.query(
    `INSERT INTO accounts(member_id,username,password_hash,must_change_password)
     VALUES ($1,$2,$3,$4) RETURNING id`, [memberId,username,hash,input.mustChangePassword === true]);
  await db.query('INSERT INTO account_roles(account_id,role_code) VALUES ($1,$2)', [account.id,role]);
  return account.id as string;
}

export async function createAdmin(pool: Pool, username: string, password: string, name: string) {
  if (!name?.trim() || name.trim().length > 100) fail(400, '姓名需为 1 至 100 个字符');
  await tx(pool, async db => {
    // Serialize first-run commands, including those executed from different replicas.
    await db.query('LOCK TABLE accounts IN SHARE ROW EXCLUSIVE MODE');
    if ((await db.query('SELECT 1 FROM accounts LIMIT 1')).rowCount) fail(409, '系统已经初始化，不能重复创建首位管理员');
    const {rows:[member]} = await db.query('INSERT INTO members(name) VALUES ($1) RETURNING id', [name.trim()]);
    const id = await insertAccount(db, member.id, {username,password,roleCode:'admin'});
    await audit(db, null, 'admin.bootstrap', id);
  });
}

// Read active assignments on every request so permission and menu changes apply to open sessions.
const sessionSQL = `
  SELECT a.id,a.username,a.must_change_password AS "mustChangePassword",m.id AS "memberId",m.name,m.email,
         m.department_id AS "departmentId",d.name AS "departmentName",r.code AS "roleCode",r.name AS "roleName",
         CASE WHEN s.mcp_scope IS NOT NULL THEN s.id END AS "mcpId",s.mcp_scope AS "mcpScope",r.data_scope AS scope,s.csrf_token AS "csrfToken",
         ARRAY(SELECT p.permission_key FROM role_permissions p WHERE p.role_code=r.code ORDER BY 1) AS actions,
         ARRAY(SELECT n.key FROM role_menus rm JOIN menus n ON n.key=rm.menu_key
               WHERE rm.role_code=r.code AND n.enabled ORDER BY n.sort_order,n.key) AS menus
  FROM sessions s JOIN accounts a ON a.id=s.account_id
  JOIN account_roles ar ON ar.account_id=a.id JOIN roles r ON r.code=ar.role_code
  JOIN members m ON m.id=a.member_id LEFT JOIN departments d ON d.id=m.department_id
  WHERE s.token_hash=$1 AND s.expires_at>now() AND a.enabled AND m.status='active'`;

function sessionDigest(request: FastifyRequest) {
  const raw = request.headers.cookie?.split(';').map(item => item.trim())
    .find(item => item.startsWith(cookieName + '='))?.slice(cookieName.length+1);
  return raw && /^[\w-]{43}$/.test(raw) ? digest(raw) : null;
}

function cookie(token: string) {
  const secure = process.env.COOKIE_SECURE === '1' ||
    (process.env.NODE_ENV === 'production' && process.env.COOKIE_SECURE !== '0');
  return cookieName+'='+token+'; Path='+prefix+'; HttpOnly; SameSite=Lax; Max-Age='+(token ? lifetime : 0)+(secure ? '; Secure' : '');
}

export async function authenticate(pool: Pool, request: FastifyRequest): Promise<Actor> {
  const bearer=request.headers.authorization?.match(/^Bearer (pw_[\w-]{43})$/)?.[1];
  const hash = bearer?digest(bearer):sessionDigest(request);
  if (!hash) fail(401,'请先登录');
  const {rows:[actor]} = await pool.query<Actor>(sessionSQL,[hash]);
  if (!actor) fail(401,'登录已失效，请重新登录');
  if(Boolean(actor.mcpScope)!==Boolean(bearer))fail(401,'凭据类型不匹配');
  if(actor.mcpScope){
    const route=(request.routeOptions.url||'').slice(prefix.length);
    if(actor.mustChangePassword||!permitted(actor.mcpScope,request.method,route))fail(403,'MCP 令牌无此权限');
    if(request.method==='GET'&&route!=='/mcp/access')await audit(pool,actor,'mcp.read',route);
    return actor;
  }
  delete actor.mcpId;
  delete actor.mcpScope;
  if (!['GET','HEAD','OPTIONS'].includes(request.method) && request.headers['x-csrf-token'] !== actor.csrfToken) {
    fail(403,'请求校验失败，请刷新页面重试');
  }
  if (actor.mustChangePassword && !['/me','/me/change-password','/auth/logout']
    .some(route => request.routeOptions.url === prefix+route)) fail(403,'请先修改初始密码');
  return actor;
}

async function profile(db: Pool | PoolClient, actor: Actor) {
  const {actions,menus,csrfToken,scope,mcpId,mcpScope,...user} = actor;
  if (user.mustChangePassword) return {user,actions:[],menus:[],csrfToken,scope};
  return {user,actions,menus,csrfToken,scope,...await publicConfig(db)};
}

// Called only after the password or an explicitly bound external identity is verified.
export async function issueSession(db: PoolClient, req: FastifyRequest, id: string, method: 'password'|'wecom') {
  const token = random();
  await db.query('DELETE FROM sessions WHERE expires_at <= now() OR token_hash=$1',[sessionDigest(req)]);
  await db.query(`INSERT INTO sessions(account_id,token_hash,csrf_token,expires_at)
    VALUES ($1,$2,$3,now()+make_interval(secs=>$4))`, [id,digest(token),random(),lifetime]);
  const {rows:[actor]} = await db.query<Actor>(sessionSQL,[digest(token)]);
  if (!actor) fail(401,'账号无效');
  await audit(db,actor,'auth.login',actor.id,{method});
  return {cookie:cookie(token),actor};
}

export async function registerIdentity(app: FastifyInstance, pool: Pool) {
  registerMcp(app,pool);
  const failures = new Map<string,{count:number,expires:number}>();
  app.post(prefix+'/auth/login', async (req,reply) => {
    const input = asObject(req.body);
    const username = typeof input.username === 'string' ? input.username.trim().slice(0,65) : '';
    const now = Date.now();
    const previous = failures.get(req.ip);
    const attempts = previous && previous.expires > now ? previous : {count:0,expires:now+300_000};
    if (attempts.count >= 10) fail(429, '登录尝试过多，请稍后再试');
    if (failures.size > 1024) {
      for (const [ip, record] of failures) if (record.expires <= now) failures.delete(ip);
    }
    attempts.count++;
    failures.set(req.ip,attempts);
    const {rows:[record]} = await pool.query('SELECT id,password_hash FROM accounts WHERE lower(username)=lower($1)', [username]);
    if (!(await matches(input.password, record?.password_hash))) {
      await audit(pool,null,'auth.failed',record?.id || 'unknown');
      fail(401,'账号或密码不正确');
    }
    const session = await tx(pool, async db => {
      // A reset or offboarding during password verification must invalidate the result.
      const checked = await db.query(`SELECT a.id FROM accounts a JOIN members m ON m.id=a.member_id
        WHERE a.id=$1 AND a.password_hash=$2 AND a.enabled AND m.status='active' FOR UPDATE OF a`, [record.id,record.password_hash]);
      if (!checked.rowCount) fail(401,'账号或密码不正确');
      const authenticated = await issueSession(db,req,record.id,'password');
      return {cookie:authenticated.cookie,data:await profile(db,authenticated.actor)};
    });
    failures.delete(req.ip);
    reply.header('set-cookie',session.cookie);
    return ok(session.data);
  });
  app.get(prefix+'/me',async req => ok(await profile(pool,req.actor)));
  app.post(prefix+'/auth/logout',async (req,reply) => {
    await tx(pool,async db => {
      await db.query('DELETE FROM sessions WHERE token_hash=$1',[sessionDigest(req)]);
      await audit(db,req.actor,'auth.logout',req.actor.id);
    });
    reply.header('set-cookie',cookie(''));
    return ok(null);
  });
  app.post(prefix+'/me/change-password',async (req,reply) => {
    const {oldPassword,newPassword} = asObject(req.body);
    if (oldPassword === newPassword) fail(400,'新密码应与原密码不同');
    const {rows:[account]} = await pool.query('SELECT password_hash FROM accounts WHERE id=$1',[req.actor.id]);
    if (!(await matches(oldPassword,account?.password_hash))) fail(400,'原密码不正确');
    const hash = await hashPassword(newPassword);
    await tx(pool,async db => {
      const changed = await db.query(`UPDATE accounts SET password_hash=$2,must_change_password=false
        WHERE id=$1 AND password_hash=$3 AND enabled`,[req.actor.id,hash,account.password_hash]);
      if (!changed.rowCount) fail(409,'账号已变更，请重新登录');
      await db.query('DELETE FROM sessions WHERE account_id=$1',[req.actor.id]);
      await audit(db,req.actor,'auth.change-password',req.actor.id);
    });
    reply.header('set-cookie',cookie(''));
    return ok(null,'密码已修改，请重新登录');
  });
  await registerAdmin(app,pool,{insertAccount,hashPassword});
}
