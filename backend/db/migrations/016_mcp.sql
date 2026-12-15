ALTER TABLE sessions ADD COLUMN mcp_scope text CHECK (mcp_scope IN ('read','write'));
CREATE TABLE mcp_previews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
  payload jsonb NOT NULL,
  summary jsonb NOT NULL,
  approved boolean NOT NULL DEFAULT false,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '10 minutes'
);
CREATE INDEX mcp_preview_expiry ON mcp_previews(expires_at);
