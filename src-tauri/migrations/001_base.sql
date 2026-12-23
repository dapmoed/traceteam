-- 001_base: metadata, operations journal, events, settings and directories.
CREATE TABLE IF NOT EXISTS meta (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  schema_version INTEGER NOT NULL,
  dataset_id TEXT NOT NULL,
  generation_id TEXT NOT NULL,
  rev INTEGER NOT NULL CHECK (rev >= 0),
  as_of_day TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS operations (
  id TEXT PRIMARY KEY,
  generation_id TEXT NOT NULL,
  request_digest TEXT NOT NULL,
  result_rev INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY,
  operation_id TEXT NOT NULL,
  rev INTEGER NOT NULL,
  ordinal INTEGER NOT NULL,
  at TEXT NOT NULL,
  day TEXT NOT NULL,
  entity_kind TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  type TEXT NOT NULL,
  before TEXT,
  after TEXT,
  meeting_id TEXT,
  comment TEXT,
  UNIQUE (rev, ordinal)
);
CREATE INDEX IF NOT EXISTS idx_events_entity ON events(entity_kind, entity_id, rev, ordinal);
CREATE INDEX IF NOT EXISTS idx_events_day ON events(day);
CREATE INDEX IF NOT EXISTS idx_events_operation ON events(operation_id);

CREATE TABLE IF NOT EXISTS workspace_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  jira_base_url TEXT NOT NULL DEFAULT '',
  trash_retention_days INTEGER NOT NULL DEFAULT 30 CHECK (trash_retention_days >= 0),
  standard_workday_minutes INTEGER NOT NULL DEFAULT 480 CHECK (standard_workday_minutes > 0),
  hide_children_of_discussed INTEGER NOT NULL DEFAULT 1 CHECK (hide_children_of_discussed IN (0, 1))
);

CREATE TABLE IF NOT EXISTS calendar_weekly (
  weekday INTEGER PRIMARY KEY CHECK (weekday BETWEEN 0 AND 6),
  minutes INTEGER NOT NULL CHECK (minutes >= 0)
);

CREATE TABLE IF NOT EXISTS roles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS employees (
  id TEXT PRIMARY KEY,
  role_id TEXT NOT NULL REFERENCES roles(id) ON UPDATE CASCADE ON DELETE RESTRICT,
  full_name TEXT NOT NULL,
  color TEXT NOT NULL,
  archived_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_employees_role ON employees(role_id);
CREATE INDEX IF NOT EXISTS idx_employees_name ON employees(full_name);

CREATE TABLE IF NOT EXISTS work_types (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS absence_types (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  unavailable INTEGER NOT NULL CHECK (unavailable IN (0, 1)),
  archived_at TEXT
);
