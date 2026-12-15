-- Destinations and credentials live in the deployment environment, never in these tables.
INSERT INTO permissions(key,name) VALUES ('connector:manage','集成管理与自动化'),('connector:use','使用模型和信息源');
INSERT INTO menus(key,name,sort_order) VALUES ('connectors','集成与自动化',180);
INSERT INTO role_permissions(role_code,permission_key)
  VALUES ('admin','connector:manage'),('admin','connector:use');
INSERT INTO role_menus(role_code,menu_key) VALUES ('admin','connectors');

CREATE TABLE connector_settings (
  channel text PRIMARY KEY,
  enabled boolean NOT NULL DEFAULT false,
  label text NOT NULL,
  version int NOT NULL DEFAULT 1,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO connector_settings(channel,label) VALUES ('automation','事件自动化'),('webhook','Webhook'),
  ('wecom','企微群机器人'),('wecom-login','企微登录'),('ai','AI 对话'),('embedding','向量模型'),('feed','信息源');

CREATE TABLE connector_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  event text NOT NULL,
  status_filter text NOT NULL DEFAULT '',
  channel text NOT NULL REFERENCES connector_settings(channel),
  recipient_id uuid REFERENCES members(id),
  enabled boolean NOT NULL DEFAULT false,
  created_by uuid NOT NULL REFERENCES accounts(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (channel IN ('automation','wecom','webhook')),
  CHECK ((channel='automation')=(recipient_id IS NOT NULL))
);
CREATE INDEX connector_active_rules ON connector_rules(event) WHERE enabled;

CREATE TABLE connector_conversations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES accounts(id),
  title text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE connector_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  channel text NOT NULL REFERENCES connector_settings(channel),
  requested_by uuid NOT NULL REFERENCES accounts(id),
  idempotency_key text NOT NULL,
  rule_id uuid REFERENCES connector_rules(id),
  event_id bigint REFERENCES audit_events(id),
  conversation_id uuid REFERENCES connector_conversations(id),
  payload jsonb NOT NULL,
  result jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','succeeded','failed','cancelled')),
  attempts integer NOT NULL DEFAULT 0,
  remaining integer NOT NULL DEFAULT 3,
  due_at timestamptz NOT NULL DEFAULT now(),
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE(channel,requested_by,idempotency_key),
  UNIQUE(rule_id,event_id)
);
CREATE INDEX connector_jobs_due ON connector_jobs(due_at) WHERE status IN ('pending','running');
CREATE INDEX connector_jobs_history ON connector_jobs(created_at DESC);
CREATE INDEX connector_jobs_conversation ON connector_jobs(conversation_id,created_at);
CREATE UNIQUE INDEX connector_jobs_one_turn ON connector_jobs(conversation_id)
  WHERE conversation_id IS NOT NULL AND status IN ('pending','running');

CREATE TABLE connector_attempts (
  job_id uuid NOT NULL REFERENCES connector_jobs(id),
  attempt integer NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error text,
  PRIMARY KEY(job_id,attempt)
);

CREATE TABLE connector_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_key text UNIQUE NOT NULL,
  title text NOT NULL,
  summary text NOT NULL,
  published text NOT NULL,
  job_id uuid NOT NULL REFERENCES connector_jobs(id),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE connector_interests (
  account_id uuid PRIMARY KEY REFERENCES accounts(id),
  terms text[] NOT NULL
);

CREATE TABLE connector_wecom_bindings (
  account_id uuid PRIMARY KEY REFERENCES accounts(id),
  corp_id text NOT NULL,
  user_id text NOT NULL,
  UNIQUE(corp_id,user_id)
);
CREATE TABLE connector_oauth_states (
  state_hash text PRIMARY KEY,
  browser_hash text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes'
);
CREATE INDEX connector_oauth_expiry ON connector_oauth_states(expires_at);

-- Capture the event and intent in the same transaction as the underlying change.
-- Only the event code, object identifier and status are allowed to leave the system.
CREATE FUNCTION connector_enqueue_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF EXISTS (SELECT FROM connector_settings WHERE channel='automation' AND enabled) THEN
    INSERT INTO connector_jobs(channel,requested_by,idempotency_key,rule_id,event_id,payload)
    SELECT r.channel,r.created_by,'event:'||r.id||':'||NEW.id,r.id,NEW.id,
      jsonb_build_object('event',NEW.action,'target',NEW.target,'status',coalesce(NEW.detail->>'status',NEW.detail->>'to',''))
    FROM connector_rules r JOIN connector_settings c ON c.channel=r.channel
    WHERE r.enabled AND c.enabled AND r.event=NEW.action
      AND (r.status_filter='' OR r.status_filter=coalesce(NEW.detail->>'status',NEW.detail->>'to',''))
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER connector_event AFTER INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION connector_enqueue_event();
