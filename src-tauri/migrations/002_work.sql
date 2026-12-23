-- 002_work: task hierarchy, cycles, periods, baselines, frozen days, dependencies, templates.
CREATE TABLE IF NOT EXISTS trash_groups (
  id TEXT PRIMARY KEY,
  removed_at TEXT NOT NULL,
  root_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('atomic', 'composite')),
  parent_id TEXT REFERENCES tasks(id) ON DELETE RESTRICT,
  title TEXT NOT NULL CHECK (length(trim(title)) > 0),
  description TEXT,
  jira_key TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  trash_group_id TEXT REFERENCES trash_groups(id) ON DELETE RESTRICT
);
CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_id);
CREATE INDEX IF NOT EXISTS idx_tasks_trash ON tasks(trash_group_id);
CREATE INDEX IF NOT EXISTS idx_tasks_jira_key ON tasks(jira_key);
CREATE INDEX IF NOT EXISTS idx_tasks_kind ON tasks(kind);

CREATE TRIGGER IF NOT EXISTS tasks_parent_insert_guard
BEFORE INSERT ON tasks
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN (SELECT parent_id FROM tasks WHERE id = NEW.parent_id) IS NOT NULL
      THEN RAISE(ABORT, 'third level forbidden')
  END;
  SELECT CASE
    WHEN (SELECT kind FROM tasks WHERE id = NEW.parent_id) IS NOT NULL
     AND (SELECT kind FROM tasks WHERE id = NEW.parent_id) != 'composite'
      THEN RAISE(ABORT, 'parent must be composite')
  END;
  SELECT CASE
    WHEN NEW.kind = 'composite'
      THEN RAISE(ABORT, 'child task must be atomic')
  END;
END;

CREATE TRIGGER IF NOT EXISTS tasks_parent_update_guard
BEFORE UPDATE OF parent_id, kind ON tasks
WHEN NEW.parent_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN (SELECT parent_id FROM tasks WHERE id = NEW.parent_id) IS NOT NULL
      THEN RAISE(ABORT, 'third level forbidden')
  END;
  SELECT CASE
    WHEN (SELECT kind FROM tasks WHERE id = NEW.parent_id) IS NOT NULL
     AND (SELECT kind FROM tasks WHERE id = NEW.parent_id) != 'composite'
      THEN RAISE(ABORT, 'parent must be composite')
  END;
  SELECT CASE
    WHEN NEW.kind = 'composite'
      THEN RAISE(ABORT, 'child task must be atomic')
  END;
END;

CREATE TRIGGER IF NOT EXISTS tasks_kind_immutable
BEFORE UPDATE OF kind ON tasks
WHEN NEW.kind != OLD.kind
BEGIN
  SELECT RAISE(ABORT, 'task kind is immutable');
END;

CREATE TABLE IF NOT EXISTS atomic_tasks (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE RESTRICT,
  work_type_id TEXT REFERENCES work_types(id) ON DELETE RESTRICT,
  status TEXT NOT NULL CHECK (status IN ('open', 'active', 'paused', 'closed')),
  first_started_on TEXT,
  first_plan_json TEXT,
  latest_cycle_id TEXT
);

CREATE TABLE IF NOT EXISTS composites (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE RESTRICT,
  lead_analyst_id TEXT REFERENCES employees(id) ON DELETE RESTRICT,
  initial_deadline TEXT NOT NULL,
  deadline TEXT NOT NULL,
  closed_on TEXT,
  corrected_closed_on TEXT,
  deadline_at_close TEXT
);

CREATE TABLE IF NOT EXISTS cycles (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK (sequence > 0),
  employee_id TEXT REFERENCES employees(id) ON DELETE RESTRICT,
  estimate_min INTEGER CHECK (estimate_min IS NULL OR estimate_min >= 0),
  requested_days INTEGER CHECK (requested_days IS NULL OR requested_days > 0),
  opened_on TEXT NOT NULL,
  closed_on TEXT,
  frozen_allocation_json TEXT,
  UNIQUE (task_id, sequence)
);
CREATE INDEX IF NOT EXISTS idx_cycles_task ON cycles(task_id);
CREATE INDEX IF NOT EXISTS idx_cycles_employee ON cycles(employee_id);

CREATE TABLE IF NOT EXISTS periods (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE RESTRICT,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  work_days INTEGER NOT NULL CHECK (work_days > 0),
  gap_before INTEGER NOT NULL DEFAULT 0 CHECK (gap_before >= 0),
  CHECK (start <= end)
);
CREATE INDEX IF NOT EXISTS idx_periods_cycle ON periods(cycle_id);
CREATE INDEX IF NOT EXISTS idx_periods_dates ON periods(start, end);

CREATE TABLE IF NOT EXISTS baseline_periods (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  work_days INTEGER NOT NULL CHECK (work_days > 0),
  gap_before INTEGER NOT NULL DEFAULT 0 CHECK (gap_before >= 0)
);
CREATE INDEX IF NOT EXISTS idx_baseline_task ON baseline_periods(task_id);

CREATE TABLE IF NOT EXISTS frozen_days (
  cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE RESTRICT,
  day TEXT NOT NULL,
  employee_id TEXT NOT NULL,
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  overflow_min INTEGER NOT NULL DEFAULT 0 CHECK (overflow_min >= 0),
  estimated_by_duration INTEGER NOT NULL CHECK (estimated_by_duration IN (0, 1)),
  PRIMARY KEY (cycle_id, day)
);

CREATE TABLE IF NOT EXISTS dependencies (
  id TEXT PRIMARY KEY,
  predecessor_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  successor_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  UNIQUE (predecessor_id, successor_id),
  CHECK (predecessor_id != successor_id)
);
CREATE INDEX IF NOT EXISTS idx_dependencies_pred ON dependencies(predecessor_id);
CREATE INDEX IF NOT EXISTS idx_dependencies_succ ON dependencies(successor_id);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS template_rows (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE RESTRICT,
  position INTEGER NOT NULL,
  title TEXT NOT NULL,
  work_type_id TEXT REFERENCES work_types(id) ON DELETE RESTRICT,
  duration_days INTEGER CHECK (duration_days IS NULL OR duration_days > 0),
  estimate_min INTEGER CHECK (estimate_min IS NULL OR estimate_min >= 0)
);
CREATE INDEX IF NOT EXISTS idx_template_rows_tpl ON template_rows(template_id);

CREATE TABLE IF NOT EXISTS template_edges (
  template_id TEXT NOT NULL REFERENCES templates(id) ON DELETE RESTRICT,
  predecessor_row_id TEXT NOT NULL REFERENCES template_rows(id) ON DELETE RESTRICT,
  successor_row_id TEXT NOT NULL REFERENCES template_rows(id) ON DELETE RESTRICT,
  PRIMARY KEY (template_id, predecessor_row_id, successor_row_id)
);
