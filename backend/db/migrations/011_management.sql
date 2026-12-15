-- No starter projects, templates, prices, or other business data.
INSERT INTO menus(key,name,sort_order) VALUES ('management','经营管理',78);
INSERT INTO permissions(key,name) VALUES
 ('management:view','查看经营报表、资源与组合'),
 ('management:edit','维护项目组合与项目模板'),
 ('management:export','导出经营报表');
INSERT INTO role_menus SELECT code,'management' FROM roles WHERE code IN ('admin','pm');
INSERT INTO role_permissions SELECT r.code,p.key FROM roles r CROSS JOIN permissions p
 WHERE r.code IN ('admin','pm') AND p.key LIKE 'management:%';

-- Store currency in yuan to the cent, regardless of the project editor's display unit.
CREATE TABLE project_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  category text NOT NULL CHECK (category IN ('travel','purchase','external','other')),
  description text NOT NULL CHECK (length(btrim(description)) BETWEEN 1 AND 500),
  amount numeric(14,2) NOT NULL CHECK (amount>0),
  spent_on date NOT NULL,
  voucher text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  voided_at timestamptz,
  voided_by uuid REFERENCES members(id),
  void_reason text
);
CREATE INDEX project_expenses_by_day ON project_expenses(project_id,spent_on);
CREATE UNIQUE INDEX project_expenses_by_voucher ON project_expenses(project_id,lower(voucher))
 WHERE voucher<>'' AND voided_at IS NULL;

-- A null member is the project default. Member-specific rates take precedence.
CREATE TABLE project_hourly_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  member_id uuid REFERENCES members(id),
  effective_on date NOT NULL,
  hourly_rate numeric(10,2) NOT NULL CHECK (hourly_rate>=0),
  created_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  UNIQUE NULLS NOT DISTINCT(project_id,member_id,effective_on)
);
CREATE INDEX approved_entry_costs ON time_entries(task_id,member_id,work_date) WHERE status='approved';

CREATE TABLE portfolios (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES members(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  objective text NOT NULL DEFAULT '',
  target_date date,
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE TABLE portfolio_projects (
  portfolio_id uuid NOT NULL REFERENCES portfolios(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id),
  PRIMARY KEY(portfolio_id,project_id)
);
CREATE INDEX portfolios_by_owner ON portfolios(owner_id,updated_at) WHERE archived_at IS NULL;
CREATE TABLE project_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES members(id),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  items jsonb NOT NULL CHECK (jsonb_typeof(items)='array' AND jsonb_array_length(items) BETWEEN 1 AND 100),
  version integer NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX project_templates_by_owner ON project_templates(owner_id,updated_at) WHERE archived_at IS NULL;

-- Scope idempotency to the authenticated account. Store only a fingerprint and result ID.
CREATE TABLE management_requests (
  account_id uuid NOT NULL REFERENCES accounts(id),
  request_id uuid NOT NULL,
  operation text NOT NULL,
  digest text NOT NULL,
  result_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(account_id,request_id)
);
