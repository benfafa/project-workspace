CREATE TABLE affairs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL CHECK (char_length(btrim(title)) BETWEEN 1 AND 300),
  description text NOT NULL DEFAULT '',
  assignee_id uuid NOT NULL REFERENCES members(id),
  created_by uuid NOT NULL REFERENCES members(id),
  start_date date NOT NULL,
  end_date date NOT NULL,
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low','medium','high')),
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo','progress','done')),
  estimated_minutes integer NOT NULL DEFAULT 0 CHECK (estimated_minutes >= 0),
  converted_task_id uuid UNIQUE REFERENCES tasks(id),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (end_date>=start_date),
  CHECK (converted_task_id IS NULL OR status='done')
);
CREATE INDEX affairs_dates ON affairs(assignee_id,start_date,end_date) WHERE converted_task_id IS NULL;
CREATE TABLE affair_participants (
  affair_id uuid REFERENCES affairs(id) ON DELETE CASCADE,
  member_id uuid REFERENCES members(id),
  PRIMARY KEY (affair_id, member_id)
);
CREATE INDEX affair_participants_member ON affair_participants(member_id,affair_id);

CREATE TABLE time_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  task_id uuid REFERENCES tasks(id),
  affair_id uuid REFERENCES affairs(id),
  source_affair_id uuid REFERENCES affairs(id),
  member_id uuid NOT NULL REFERENCES members(id),
  work_date date NOT NULL DEFAULT current_date,
  minutes integer NOT NULL CHECK (minutes BETWEEN 1 AND 1440),
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','rejected')),
  version integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (num_nonnulls(task_id,affair_id)=1)
);
CREATE INDEX time_entries_task ON time_entries(task_id);
CREATE INDEX time_entries_affair ON time_entries(affair_id);
CREATE INDEX time_entries_member ON time_entries(member_id,work_date);
