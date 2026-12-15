-- M3 Daily Collaboration: requirements, timesheet approval, notifications, weekly reports,
-- documents, PRDs, knowledge, announcements, evaluations.
-- Business tables start empty; only system definitions (permissions, menus, dictionaries) are seeded.

CREATE SEQUENCE requirement_code_sequence;

CREATE TABLE requirements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 64),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '',
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft','reviewing','approved','rejected','implementing','completed','closed')),
  proposer_id uuid NOT NULL REFERENCES members(id),
  assignee_id uuid REFERENCES members(id),
  reviewer_id uuid REFERENCES members(id),
  review_comment text NOT NULL DEFAULT '',
  reviewed_at timestamptz,
  custom_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  UNIQUE (project_id, id)
);
CREATE UNIQUE INDEX requirements_unique_code ON requirements(project_id, lower(code));
CREATE INDEX requirements_project_status ON requirements(project_id, status) WHERE archived_at IS NULL;

CREATE TABLE requirement_tasks (
  project_id uuid NOT NULL,
  requirement_id uuid NOT NULL,
  task_id uuid NOT NULL,
  created_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (requirement_id, task_id),
  FOREIGN KEY (project_id, requirement_id) REFERENCES requirements(project_id, id) ON DELETE CASCADE,
  FOREIGN KEY (project_id, task_id) REFERENCES tasks(project_id, id) ON DELETE CASCADE
);
CREATE INDEX requirement_tasks_by_task ON requirement_tasks(task_id);

CREATE TABLE requirement_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  requirement_id uuid NOT NULL REFERENCES requirements(id) ON DELETE CASCADE,
  reviewer_id uuid NOT NULL REFERENCES members(id),
  decision text NOT NULL CHECK (decision IN ('approved','rejected','changes_requested')),
  comment text NOT NULL DEFAULT '',
  from_status text NOT NULL,
  to_status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX requirement_reviews_by_req ON requirement_reviews(requirement_id, created_at DESC);

ALTER TABLE time_entries
  ADD COLUMN IF NOT EXISTS submitted_at timestamptz,
  ADD COLUMN IF NOT EXISTS approver_id uuid REFERENCES members(id),
  ADD COLUMN IF NOT EXISTS reviewed_at timestamptz,
  ADD COLUMN IF NOT EXISTS review_comment text NOT NULL DEFAULT '';

CREATE TABLE weekly_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL REFERENCES members(id),
  week_start date NOT NULL,
  week_end date NOT NULL,
  summary text NOT NULL DEFAULT '',
  next_plan text NOT NULL DEFAULT '',
  risks text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  approver_id uuid REFERENCES members(id),
  submitted_at timestamptz,
  reviewed_at timestamptz,
  review_comment text NOT NULL DEFAULT '',
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (member_id, week_start),
  CHECK (week_end >= week_start)
);
CREATE INDEX weekly_reports_period ON weekly_reports(week_start, week_end);

CREATE TABLE approvals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  type text NOT NULL CHECK (type IN ('timesheet','weekly_report','requirement','general')),
  target_id uuid NOT NULL,
  project_id uuid REFERENCES projects(id),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  summary text NOT NULL DEFAULT '',
  applicant_id uuid NOT NULL REFERENCES members(id),
  approver_id uuid NOT NULL REFERENCES members(id),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
  decision_comment text NOT NULL DEFAULT '',
  decided_by uuid REFERENCES members(id),
  decided_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (applicant_id <> approver_id),
  CHECK (decided_by IS NULL OR decided_by <> applicant_id)
);
CREATE UNIQUE INDEX approvals_one_pending_per_target ON approvals(type, target_id) WHERE status = 'pending';
CREATE INDEX approvals_by_approver ON approvals(approver_id, status, created_at DESC);
CREATE INDEX approvals_by_applicant ON approvals(applicant_id, created_at DESC);

CREATE TABLE notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_id uuid NOT NULL REFERENCES members(id),
  sender_id uuid REFERENCES members(id),
  category text NOT NULL DEFAULT 'system'
    CHECK (category IN ('approval','requirement','timesheet','report','document','knowledge','announcement','evaluation','system')),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  content text NOT NULL DEFAULT '',
  route text NOT NULL DEFAULT '',
  target_type text NOT NULL DEFAULT '',
  target_id uuid,
  read_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX notifications_recipient_unread ON notifications(recipient_id, created_at DESC) WHERE read_at IS NULL;
CREATE INDEX notifications_recipient_time ON notifications(recipient_id, created_at DESC);

CREATE TABLE documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '',
  visibility text NOT NULL DEFAULT 'project' CHECK (visibility IN ('project','personal','public')),
  project_id uuid REFERENCES projects(id),
  category text NOT NULL DEFAULT 'general',
  filename text NOT NULL CHECK (char_length(btrim(filename)) BETWEEN 1 AND 255),
  mime_type text NOT NULL DEFAULT 'application/octet-stream',
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  storage_key text UNIQUE NOT NULL,
  custom_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  uploaded_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK ((visibility = 'project' AND project_id IS NOT NULL) OR (visibility <> 'project' AND project_id IS NULL))
);
CREATE INDEX documents_project ON documents(project_id, created_at DESC) WHERE archived_at IS NULL;
CREATE INDEX documents_uploader ON documents(uploaded_by, created_at DESC) WHERE archived_at IS NULL;

CREATE TABLE prds (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  requirement_id uuid REFERENCES requirements(id),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  content text NOT NULL DEFAULT '',
  version_label text NOT NULL DEFAULT 'v1.0',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','reviewing','approved','archived')),
  author_id uuid NOT NULL REFERENCES members(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz
);
CREATE INDEX prds_project ON prds(project_id, updated_at DESC) WHERE archived_at IS NULL;

CREATE TABLE knowledge_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  category text NOT NULL DEFAULT 'general',
  content text NOT NULL DEFAULT '',
  tags text[] NOT NULL DEFAULT '{}',
  visibility text NOT NULL DEFAULT 'public' CHECK (visibility IN ('public','project','department')),
  project_id uuid REFERENCES projects(id),
  department_id uuid REFERENCES departments(id),
  author_id uuid NOT NULL REFERENCES members(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK (
    (visibility = 'project' AND project_id IS NOT NULL AND department_id IS NULL) OR
    (visibility = 'department' AND department_id IS NOT NULL AND project_id IS NULL) OR
    (visibility = 'public' AND project_id IS NULL AND department_id IS NULL)
  )
);
CREATE INDEX knowledge_articles_time ON knowledge_articles(updated_at DESC) WHERE archived_at IS NULL;

CREATE TABLE knowledge_favorites (
  article_id uuid NOT NULL REFERENCES knowledge_articles(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (article_id, member_id)
);
CREATE INDEX knowledge_favorites_member ON knowledge_favorites(member_id, created_at DESC);

CREATE TABLE knowledge_recommendations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  article_id uuid NOT NULL REFERENCES knowledge_articles(id) ON DELETE CASCADE,
  sender_id uuid NOT NULL REFERENCES members(id),
  recipient_id uuid NOT NULL REFERENCES members(id),
  note text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (sender_id <> recipient_id)
);
CREATE INDEX knowledge_recommendations_recipient ON knowledge_recommendations(recipient_id, created_at DESC);

CREATE TABLE announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 50000),
  scope text NOT NULL DEFAULT 'all' CHECK (scope IN ('all','department','project')),
  department_id uuid REFERENCES departments(id),
  project_id uuid REFERENCES projects(id),
  pinned boolean NOT NULL DEFAULT false,
  author_id uuid NOT NULL REFERENCES members(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  CHECK (
    (scope = 'department' AND department_id IS NOT NULL AND project_id IS NULL) OR
    (scope = 'project' AND project_id IS NOT NULL AND department_id IS NULL) OR
    (scope = 'all' AND department_id IS NULL AND project_id IS NULL)
  )
);
CREATE INDEX announcements_time ON announcements(pinned DESC, created_at DESC) WHERE archived_at IS NULL;

CREATE TABLE announcement_reads (
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id),
  read_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, member_id)
);

CREATE TABLE announcement_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id),
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 5000),
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX announcement_comments_by_ann ON announcement_comments(announcement_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE evaluations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  target_type text NOT NULL CHECK (target_type IN ('weekly_report','task','member')),
  target_id uuid NOT NULL,
  member_id uuid NOT NULL REFERENCES members(id),
  evaluator_id uuid NOT NULL REFERENCES members(id),
  score integer NOT NULL CHECK (score BETWEEN 1 AND 5),
  comment text NOT NULL DEFAULT '',
  period text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (member_id <> evaluator_id)
);
CREATE INDEX evaluations_by_member ON evaluations(member_id, created_at DESC);
CREATE INDEX evaluations_by_target ON evaluations(target_type, target_id);

-- Seed M3 permissions, menus, dictionaries, and built-in role grants.
INSERT INTO permissions(key, name) VALUES
  ('requirement:view','查看需求'), ('requirement:create','创建需求'), ('requirement:edit','编辑需求'), ('requirement:review','评审需求'),
  ('timesheet:view','查看工时'), ('timesheet:approve','审批工时'),
  ('approval:view','查看审批'), ('approval:approve','处理审批'),
  ('report:view','查看周报'), ('report:create','填报周报'),
  ('document:view','查看文档'), ('document:upload','上传文档'), ('document:delete','删除文档'),
  ('prd:view','查看 PRD'), ('prd:edit','维护 PRD'),
  ('knowledge:view','查看知识'), ('knowledge:edit','维护知识'),
  ('announcement:view','查看公告'), ('announcement:publish','发布公告'),
  ('evaluation:view','查看评价'), ('evaluation:create','提交评价')
ON CONFLICT DO NOTHING;

INSERT INTO menus(key, name, sort_order) VALUES
  ('requirements','需求管理',25),
  ('timesheet','工时与周报',52),
  ('approvals','审批中心',54),
  ('notifications','消息通知',56),
  ('documents','文档中心',62),
  ('prd','PRD 管理',64),
  ('knowledge','知识库',66),
  ('announcements','公告栏',68),
  ('evaluations','工作评价',72)
ON CONFLICT DO NOTHING;

INSERT INTO role_menus(role_code, menu_key)
  SELECT r.code, m.key FROM roles r CROSS JOIN menus m
  WHERE r.code IN ('admin','pm','member')
    AND m.key IN ('requirements','timesheet','approvals','notifications','documents','prd','knowledge','announcements','evaluations')
ON CONFLICT DO NOTHING;

INSERT INTO role_permissions(role_code, permission_key)
  SELECT r.code, p.key FROM roles r CROSS JOIN permissions p
  WHERE p.key IN (
    'requirement:view','requirement:create','requirement:edit','requirement:review',
    'timesheet:view','timesheet:approve','approval:view','approval:approve',
    'report:view','report:create','document:view','document:upload','document:delete',
    'prd:view','prd:edit','knowledge:view','knowledge:edit',
    'announcement:view','announcement:publish','evaluation:view','evaluation:create'
  ) AND (
    r.code IN ('admin','pm') OR (
      r.code = 'member' AND p.key IN (
        'requirement:view','requirement:create','requirement:edit',
        'timesheet:view','approval:view','report:view','report:create',
        'document:view','document:upload','prd:view','prd:edit',
        'knowledge:view','knowledge:edit','announcement:view','evaluation:view'
      )
    )
  )
ON CONFLICT DO NOTHING;

INSERT INTO dictionary_items(dictionary_key, value, label, tone, sort_order) VALUES
  ('requirement-status','draft','草稿','default',1),
  ('requirement-status','reviewing','评审中','warning',2),
  ('requirement-status','approved','已通过','success',3),
  ('requirement-status','rejected','已驳回','error',4),
  ('requirement-status','implementing','研发中','processing',5),
  ('requirement-status','completed','已完成','success',6),
  ('requirement-status','closed','已关闭','default',7),
  ('approval-status','pending','待审批','warning',1),
  ('approval-status','approved','已通过','success',2),
  ('approval-status','rejected','已驳回','error',3)
ON CONFLICT DO NOTHING;
