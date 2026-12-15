ALTER TABLE sessions ADD COLUMN mcp_projects uuid[], ADD COLUMN mcp_tools text[];
ALTER TABLE accounts ADD COLUMN mcp_approval text NOT NULL DEFAULT 'batch'
  CHECK (mcp_approval IN ('batch','all'));
ALTER TABLE mcp_previews ADD COLUMN operation text NOT NULL DEFAULT 'batch';
CREATE INDEX audit_events_mcp_owner ON audit_events(account_id,id DESC)
  WHERE action LIKE 'mcp.%' OR detail->>'source'='mcp';
