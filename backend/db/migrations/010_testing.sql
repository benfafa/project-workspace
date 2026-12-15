CREATE TABLE qa_plans (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 project_id uuid NOT NULL REFERENCES projects(id),
 title text NOT NULL, owner_id uuid NOT NULL REFERENCES members(id),
 due date, closed boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qa_by_project ON qa_plans(project_id);
CREATE TABLE qa_cases (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), plan_id uuid NOT NULL REFERENCES qa_plans(id),
 title text NOT NULL, steps text NOT NULL, expected text NOT NULL, version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qa_by_plan ON qa_cases(plan_id);
CREATE TABLE qa_runs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), case_id uuid NOT NULL REFERENCES qa_cases(id),
 tester_id uuid NOT NULL REFERENCES members(id), passed boolean NOT NULL, actual text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE
);
CREATE INDEX qa_by_case ON qa_runs(case_id,sequence DESC);
CREATE TABLE qa_defects (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), run_id uuid NOT NULL UNIQUE REFERENCES qa_runs(id),
 assignee_id uuid NOT NULL REFERENCES members(id), severity text NOT NULL CHECK(severity IN ('high','medium','low')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','fixed','closed')), version integer NOT NULL DEFAULT 1
);
CREATE TABLE qa_changes (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, defect_id uuid NOT NULL REFERENCES qa_defects(id),
 actor_id uuid NOT NULL REFERENCES members(id), action text NOT NULL, note text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX qa_by_defect ON qa_changes(defect_id);
INSERT INTO menus(key,name,sort_order) VALUES ('testing','测试管理',75);
INSERT INTO permissions(key,name) VALUES ('qa:view','查看测试'),('qa:plan','管理测试计划'),('qa:run','执行用例及处理缺陷');
INSERT INTO role_menus(role_code,menu_key) VALUES ('admin','testing'),('pm','testing'),('member','testing');
INSERT INTO role_permissions(role_code,permission_key)
SELECT code,key FROM roles CROSS JOIN permissions
WHERE (code IN ('admin','pm','member') AND key IN ('qa:view','qa:run')) OR (code IN ('admin','pm') AND key='qa:plan');
