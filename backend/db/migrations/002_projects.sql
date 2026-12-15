-- Business tables start empty. Membership and personnel history survive archiving.
CREATE SEQUENCE project_code_sequence;

CREATE TABLE projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  code text NOT NULL CHECK (char_length(code) BETWEEN 1 AND 64),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  manager_id uuid NOT NULL REFERENCES members(id),
  department_id uuid REFERENCES departments(id),
  start_date date,
  end_date date,
  status text NOT NULL DEFAULT 'developing'
    CHECK (status IN ('developing','testing','releasing','maintaining','paused','completed','archived')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  budget numeric(18,2) NOT NULL DEFAULT 0 CHECK (budget >= 0),
  custom_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  created_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (end_date >= start_date),
  CHECK ((status = 'archived') = (archived_at IS NOT NULL))
);
CREATE UNIQUE INDEX projects_unique_code ON projects(lower(code));
CREATE INDEX projects_department ON projects(department_id) WHERE archived_at IS NULL;
CREATE INDEX projects_manager ON projects(manager_id) WHERE archived_at IS NULL;

CREATE TABLE project_members (
  project_id uuid NOT NULL REFERENCES projects(id),
  member_id uuid NOT NULL REFERENCES members(id),
  joined_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, member_id)
);
CREATE INDEX project_members_by_member ON project_members(member_id, project_id);

CREATE TABLE milestones (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  owner_id uuid REFERENCES members(id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  start_date date,
  end_date date,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_progress','completed')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date >= start_date)
);
CREATE INDEX milestones_by_project ON milestones(project_id, end_date);

CREATE TABLE project_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 200),
  description text NOT NULL DEFAULT '',
  release_date date,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','released')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (project_id, name)
);

CREATE TABLE tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id uuid NOT NULL REFERENCES projects(id),
  parent_id uuid,
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '',
  tag text NOT NULL DEFAULT '',
  assignee_id uuid REFERENCES members(id),
  start_date date,
  end_date date,
  due date,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending','in_progress','submitted','reviewing','completed')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('high','medium','low')),
  progress integer NOT NULL DEFAULT 0 CHECK (progress BETWEEN 0 AND 100),
  estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0),
  story_points numeric(8,2) NOT NULL DEFAULT 0 CHECK (story_points >= 0),
  custom_fields jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(custom_fields) = 'object'),
  created_by uuid NOT NULL REFERENCES members(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  UNIQUE(project_id, id),
  FOREIGN KEY (project_id, parent_id) REFERENCES tasks(project_id, id),
  CHECK (parent_id IS DISTINCT FROM id),
  CHECK (end_date >= start_date)
);
CREATE INDEX tasks_project_status ON tasks(project_id, status) WHERE archived_at IS NULL;
CREATE INDEX tasks_assignee_dates ON tasks(assignee_id, start_date, end_date) WHERE archived_at IS NULL;
CREATE INDEX tasks_parent ON tasks(parent_id) WHERE archived_at IS NULL;

CREATE TABLE task_participants (
  task_id uuid NOT NULL REFERENCES tasks(id),
  member_id uuid NOT NULL REFERENCES members(id),
  PRIMARY KEY (task_id, member_id)
);
CREATE INDEX task_participants_by_member ON task_participants(member_id, task_id);

CREATE TABLE task_dependencies (
  project_id uuid NOT NULL,
  task_id uuid NOT NULL,
  depends_on_id uuid NOT NULL,
  PRIMARY KEY(task_id, depends_on_id),
  FOREIGN KEY(project_id, task_id) REFERENCES tasks(project_id, id),
  FOREIGN KEY(project_id, depends_on_id) REFERENCES tasks(project_id, id),
  CHECK (task_id <> depends_on_id)
);
CREATE INDEX task_dependencies_by_target ON task_dependencies(depends_on_id);

CREATE TABLE task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id),
  member_id uuid NOT NULL REFERENCES members(id),
  content text NOT NULL CHECK (char_length(btrim(content)) BETWEEN 1 AND 10000),
  category text NOT NULL DEFAULT 'discussion',
  created_at timestamptz NOT NULL DEFAULT now(),
  deleted_at timestamptz
);
CREATE INDEX task_comments_by_task ON task_comments(task_id, created_at) WHERE deleted_at IS NULL;

CREATE TABLE task_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid NOT NULL REFERENCES tasks(id),
  actor_id uuid NOT NULL REFERENCES members(id),
  action text NOT NULL,
  detail jsonb NOT NULL DEFAULT '{}',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX task_events_by_task ON task_events(task_id, created_at);
