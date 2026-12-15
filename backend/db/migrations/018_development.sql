CREATE TABLE github_bindings (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES projects(id),
 repository text NOT NULL,
 secret text,
 created_at timestamptz NOT NULL DEFAULT now(),
 last_received timestamptz
);
CREATE UNIQUE INDEX github_active_binding ON github_bindings(project_id,repository) WHERE secret IS NOT NULL;
CREATE TABLE github_deliveries (
 binding_id uuid NOT NULL REFERENCES github_bindings(id),
 digest text NOT NULL,
 received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(binding_id,digest)
);
CREATE TABLE development_events (
 id bigserial PRIMARY KEY,
 binding_id uuid NOT NULL REFERENCES github_bindings(id),
 task_id uuid NOT NULL REFERENCES tasks(id),
 kind text NOT NULL,
 ref text NOT NULL,
 title text NOT NULL,
 state text NOT NULL,
 author text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX development_task ON development_events(task_id,id DESC);
CREATE INDEX development_ref ON development_events(binding_id,kind,ref);
CREATE UNIQUE INDEX development_commit ON development_events(binding_id,task_id,ref) WHERE kind='commit';

-- Keep existing unscoped credentials at their v0.3 tool set.
UPDATE sessions SET mcp_tools=ARRAY['workspace_overview','list_projects','project_members','project_activity',
 'list_tasks','get_task','search_workspace','list_notifications','search_knowledge','read_document'] ||
 CASE WHEN mcp_scope='write' THEN ARRAY['create_task','update_task','comment_task','create_affair','draft_hours','preview_tasks','confirm_tasks']
 ELSE '{}'::text[] END WHERE mcp_scope IS NOT NULL AND mcp_tools IS NULL;
