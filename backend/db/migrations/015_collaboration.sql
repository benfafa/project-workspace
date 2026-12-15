ALTER TABLE task_comments ADD COLUMN reply_to uuid REFERENCES task_comments(id);
ALTER TABLE task_comments ADD COLUMN mentions uuid[] NOT NULL DEFAULT '{}';
CREATE TABLE task_watches(
  task_id uuid NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  member_id uuid NOT NULL REFERENCES members(id) ON DELETE CASCADE,
  PRIMARY KEY(task_id,member_id)
);
ALTER TABLE documents ADD COLUMN task_id uuid REFERENCES tasks(id);
CREATE INDEX task_files ON documents(task_id) WHERE archived_at IS NULL;
ALTER TABLE notifications DROP CONSTRAINT notifications_category_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_category_check CHECK
  (category IN ('task','approval','requirement','timesheet','report','document','knowledge','announcement','evaluation','system'));
CREATE TABLE dashboard_preferences(
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  layout jsonb NOT NULL
);
