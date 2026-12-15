-- Project-owned tender records. Public documents and documents of this project may be linked.
CREATE SEQUENCE tender_reference;
CREATE TABLE tenders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  code text NOT NULL,
  title text NOT NULL,
  customer text NOT NULL DEFAULT '',
  owner_id uuid NOT NULL REFERENCES members,
  start_date date, end_date date NOT NULL,
  CHECK (start_date IS NULL OR start_date <= end_date),
  quote numeric(14,2) CHECK (quote >= 0),
  content text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','preparing','submitted','won','lost','void')),
  created_by uuid NOT NULL REFERENCES members,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  UNIQUE(id,project_id)
);
CREATE UNIQUE INDEX tender_unique_code ON tenders(lower(code));
CREATE INDEX tender_period ON tenders(project_id,end_date) WHERE archived_at IS NULL;
CREATE TABLE tender_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES tenders,
  kind text NOT NULL CHECK(kind IN ('task','check')),
  title text NOT NULL,
  assignee_id uuid NOT NULL REFERENCES members,
  due_date date,
  note text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK(status IN ('todo','progress','done')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX tender_work ON tender_tasks(tender_id,kind,created_at);

CREATE TABLE tender_materials (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  title text NOT NULL,
  category text NOT NULL,
  content text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES members,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz,
  UNIQUE(id,project_id)
);
CREATE INDEX tender_materials_project ON tender_materials(project_id,category) WHERE archived_at IS NULL;
CREATE TABLE tender_sources (
  tender_id uuid NOT NULL,
  material_id uuid NOT NULL,
  project_id uuid NOT NULL,
  PRIMARY KEY(tender_id,material_id),
  FOREIGN KEY(tender_id,project_id) REFERENCES tenders(id,project_id),
  FOREIGN KEY(material_id,project_id) REFERENCES tender_materials(id,project_id)
);
-- Unlinking an old source leaves the file and its association history intact.
CREATE TABLE tender_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES documents,
  tender_id uuid REFERENCES tenders,
  material_id uuid REFERENCES tender_materials,
  CHECK(num_nonnulls(tender_id,material_id)=1),
  linked_at timestamptz NOT NULL DEFAULT now(),
  removed_at timestamptz
);
CREATE UNIQUE INDEX tender_file_once ON tender_files(tender_id,document_id) WHERE removed_at IS NULL;
CREATE UNIQUE INDEX material_file_once ON tender_files(material_id,document_id) WHERE removed_at IS NULL;

CREATE TABLE tender_settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
  extraction boolean NOT NULL DEFAULT false,
  scoring boolean NOT NULL DEFAULT false,
  version integer NOT NULL DEFAULT 1
);
INSERT INTO tender_settings DEFAULT VALUES;
CREATE TABLE tender_rules (
  tender_id uuid NOT NULL REFERENCES tenders,
  revision integer NOT NULL,
  rules jsonb NOT NULL CHECK(jsonb_typeof(rules)='array'),
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES members,
  PRIMARY KEY(tender_id,revision)
);
CREATE TABLE tender_results (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tender_id uuid NOT NULL REFERENCES tenders,
  tender_version integer NOT NULL,
  rule_revision integer,
  FOREIGN KEY(tender_id,rule_revision) REFERENCES tender_rules(tender_id,revision),
  kind text NOT NULL CHECK(kind IN ('manual','extract','auto')),
  source_hash text NOT NULL,
  request_hash text NOT NULL,
  result jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  created_by uuid NOT NULL REFERENCES members,
  UNIQUE(tender_id,request_hash)
);
CREATE INDEX tender_results_by_date ON tender_results(tender_id,created_at DESC);

CREATE TABLE project_mindmaps (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_by uuid NOT NULL REFERENCES members,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version integer NOT NULL DEFAULT 1,
  archived_at timestamptz
);
CREATE INDEX project_mindmaps_project ON project_mindmaps(project_id) WHERE archived_at IS NULL;
CREATE TABLE project_mindmap_revisions (
  map_id uuid NOT NULL REFERENCES project_mindmaps,
  revision integer NOT NULL,
  tree jsonb NOT NULL CHECK(jsonb_typeof(tree)='object'),
  created_by uuid NOT NULL REFERENCES members,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(map_id,revision)
);

INSERT INTO menus(key,name,sort_order) VALUES ('tenders','标书与脑图',92);
INSERT INTO permissions(key,name) VALUES
 ('tender:view','查看标书和素材'), ('tender:edit','管理标书、任务与规则'),
 ('tender:task','处理分配给我的标书任务'), ('tender:analyze','标书解析与评分'),
 ('tender:config','配置标书解析与评分开关'), ('material:edit','维护项目素材'),
 ('mindmap:view','查看项目脑图'), ('mindmap:edit','新建和维护项目脑图');
INSERT INTO role_menus(role_code,menu_key) VALUES ('admin','tenders'),('pm','tenders'),('member','tenders');
INSERT INTO role_permissions(role_code,permission_key)
 SELECT r.code,p.key FROM roles r CROSS JOIN permissions p
 WHERE p.key IN ('tender:view','tender:edit','tender:task','tender:analyze','tender:config','material:edit','mindmap:view','mindmap:edit')
   AND (r.code='admin' OR (r.code='pm' AND p.key<>'tender:config')
     OR (r.code='member' AND p.key IN ('tender:view','tender:task','mindmap:view','mindmap:edit')));
