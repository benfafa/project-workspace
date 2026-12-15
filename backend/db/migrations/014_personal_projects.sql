CREATE TABLE personal_projects (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  project_id uuid NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  favorite boolean NOT NULL DEFAULT false,
  visited_at timestamptz,
  PRIMARY KEY(account_id,project_id)
);
CREATE INDEX project_activity_target ON audit_events(target,created_at DESC) WHERE action LIKE 'project.%';
