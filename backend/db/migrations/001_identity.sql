-- A fresh installation contains only system definitions. The first account is created by the admin CLI.
CREATE TABLE departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  parent_id uuid REFERENCES departments(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (id <> parent_id),
  UNIQUE NULLS NOT DISTINCT (parent_id, name)
);

CREATE TABLE members (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (btrim(name) <> ''),
  email text NOT NULL DEFAULT '',
  department_id uuid REFERENCES departments(id),
  job_title text NOT NULL DEFAULT '',
  level text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','left')),
  left_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX members_department_idx ON members(department_id);

CREATE TABLE accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid UNIQUE NOT NULL REFERENCES members(id),
  username text NOT NULL CHECK (username = btrim(username) AND char_length(username) BETWEEN 2 AND 64),
  password_hash text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX accounts_username_idx ON accounts(lower(username));

CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  token_hash text UNIQUE NOT NULL,
  csrf_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL
);
CREATE INDEX sessions_account_idx ON sessions(account_id);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);

CREATE TABLE roles (
  code text PRIMARY KEY,
  name text UNIQUE NOT NULL,
  data_scope text NOT NULL CHECK (data_scope IN ('all','department','project','self')),
  built_in boolean NOT NULL DEFAULT false
);
-- One effective role per account. Keep the mapping separate for later per-action scopes.
CREATE TABLE account_roles (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  role_code text NOT NULL REFERENCES roles(code)
);
CREATE INDEX account_roles_role_idx ON account_roles(role_code);

CREATE TABLE permissions (key text PRIMARY KEY, name text NOT NULL);
CREATE TABLE role_permissions (
  role_code text NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  permission_key text NOT NULL REFERENCES permissions(key),
  PRIMARY KEY(role_code,permission_key)
);
CREATE TABLE menus (
  key text PRIMARY KEY,
  name text NOT NULL,
  sort_order integer NOT NULL,
  enabled boolean NOT NULL DEFAULT true
);
CREATE TABLE role_menus (
  role_code text NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
  menu_key text NOT NULL REFERENCES menus(key),
  PRIMARY KEY(role_code,menu_key)
);
CREATE TABLE settings (
  id integer PRIMARY KEY CHECK(id=1),
  workspace_name text NOT NULL,
  version integer NOT NULL DEFAULT 1
);
CREATE TABLE dictionary_items (
  dictionary_key text NOT NULL,
  value text NOT NULL,
  label text NOT NULL,
  tone text NOT NULL DEFAULT 'default',
  color text NOT NULL DEFAULT '',
  enabled boolean NOT NULL DEFAULT true,
  sort_order integer NOT NULL,
  PRIMARY KEY(dictionary_key,value)
);
CREATE TABLE field_definitions (
  object_type text NOT NULL CHECK (object_type IN ('task','project','document','requirement','test')),
  key text NOT NULL,
  label text NOT NULL,
  type text NOT NULL CHECK (type IN ('text','textarea','date','number','checkbox','select')),
  enabled boolean NOT NULL DEFAULT true,
  required boolean NOT NULL DEFAULT false,
  options text[] NOT NULL DEFAULT '{}',
  sort_order integer NOT NULL,
  PRIMARY KEY(object_type,key)
);

CREATE TABLE audit_events (
  id bigserial PRIMARY KEY,
  account_id uuid REFERENCES accounts(id),
  action text NOT NULL,
  target text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_events_time_idx ON audit_events(created_at DESC);
CREATE INDEX audit_events_account_idx ON audit_events(account_id,id DESC);

INSERT INTO settings(id, workspace_name) VALUES (1,'团队工作台') ON CONFLICT DO NOTHING;
INSERT INTO permissions(key,name) VALUES
 ('project:view','查看项目'), ('project:create','创建项目'), ('project:edit','维护项目和成员'),
 ('project:archive','归档项目'), ('task:view','查看任务'), ('task:create','创建任务'),
 ('task:edit','编辑任务'), ('task:delete','归档任务'), ('task:dispatch','分派任务'),
 ('affair:view','查看事务'), ('affair:create','维护本人事务'), ('affair:manage','管理可见事务'),
 ('cost:view','查看成本'), ('cost:edit','编辑成本'), ('timesheet:edit','登记工时'),
 ('member:create','创建成员'), ('member:edit','编辑成员'), ('member:delete','办理离职'),
 ('department:manage','维护部门'), ('admin:access','进入管理中心'), ('admin:users','账号管理'),
 ('admin:roles','角色授权'), ('admin:menus','菜单管理'), ('admin:dicts','字典管理'),
 ('admin:config','系统与字段配置'), ('admin:audit','查看审计')
ON CONFLICT DO NOTHING;

INSERT INTO menus(key,name,sort_order) VALUES
 ('dashboard','总览看板',10), ('projects','项目管理',20), ('tasks','任务看板',30),
 ('team-schedule','团队排期',40), ('my-affairs','我的事务',50), ('mobile-work','我的工作',60),
 ('search','全局搜索',70), ('team','团队管理',80),
 ('admin-center','管理中心',90), ('work-item-config','工作项配置',100)
ON CONFLICT DO NOTHING;

-- Only seed grants for newly created roles. Rerunning the seed must not restore revoked permissions.
WITH added AS (
  INSERT INTO roles(code,name,data_scope,built_in) VALUES
    ('admin','系统管理员','all',true), ('pm','项目经理','project',true), ('member','普通成员','project',true)
  ON CONFLICT DO NOTHING RETURNING code
), grant_menus AS (
  INSERT INTO role_menus(role_code,menu_key)
    SELECT a.code,m.key FROM added a CROSS JOIN menus m
    WHERE a.code='admin' OR m.key NOT IN ('admin-center','work-item-config')
)
INSERT INTO role_permissions(role_code,permission_key)
 SELECT a.code,p.key FROM added a CROSS JOIN permissions p
 WHERE a.code='admin'
    OR p.key IN ('project:view','task:view','task:create','task:edit','affair:view','affair:create','timesheet:edit')
    OR (a.code='pm' AND p.key IN ('project:create','project:edit','project:archive','task:delete','task:dispatch','affair:manage'));

INSERT INTO dictionary_items(dictionary_key,value,label,tone,sort_order) VALUES
 ('task-status','pending','待处理','default',1), ('task-status','in_progress','进行中','processing',2),
 ('task-status','submitted','已提交','warning',3), ('task-status','reviewing','审核中','warning',4),
 ('task-status','completed','已完成','success',5),
 ('affair-status','todo','待处理','default',1), ('affair-status','progress','进行中','processing',2),
 ('affair-status','done','已完成','success',3),
 ('project-status','developing','开发中','processing',1), ('project-status','testing','测试中','warning',2),
 ('project-status','releasing','即将上线','processing',3), ('project-status','maintaining','维护中','default',4),
 ('project-status','paused','已暂停','warning',5), ('project-status','completed','已完成','success',6),
 ('project-status','archived','已归档','default',7),
 ('priority','high','高','error',1), ('priority','medium','中','warning',2), ('priority','low','低','default',3)
ON CONFLICT DO NOTHING;
