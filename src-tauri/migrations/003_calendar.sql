-- 003_calendar: imported production calendar, absences and schedule conflicts.
CREATE TABLE IF NOT EXISTS calendar_imports (
  id TEXT PRIMARY KEY,
  year INTEGER NOT NULL,
  country TEXT NOT NULL,
  source TEXT NOT NULL,
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS calendar_days (
  day TEXT NOT NULL,
  layer TEXT NOT NULL CHECK (layer IN ('import', 'override')),
  kind TEXT NOT NULL CHECK (kind IN ('workday', 'weekend', 'holiday', 'short', 'working_weekend')),
  minutes INTEGER NOT NULL CHECK (minutes >= 0),
  label TEXT,
  import_id TEXT REFERENCES calendar_imports(id) ON DELETE RESTRICT,
  year INTEGER,
  source TEXT,
  import_day TEXT,
  PRIMARY KEY (day, layer)
);
CREATE INDEX IF NOT EXISTS idx_calendar_days_import ON calendar_days(import_id);

CREATE TABLE IF NOT EXISTS absences (
  id TEXT PRIMARY KEY,
  employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  type_id TEXT NOT NULL REFERENCES absence_types(id) ON DELETE RESTRICT,
  start TEXT NOT NULL,
  end TEXT NOT NULL,
  comment TEXT,
  UNIQUE (employee_id, type_id, start, end),
  CHECK (start <= end)
);
CREATE INDEX IF NOT EXISTS idx_absences_employee ON absences(employee_id);
CREATE INDEX IF NOT EXISTS idx_absences_dates ON absences(start, end);

CREATE TABLE IF NOT EXISTS schedule_conflicts (
  id TEXT PRIMARY KEY,
  cycle_id TEXT NOT NULL REFERENCES cycles(id) ON DELETE RESTRICT,
  day TEXT NOT NULL,
  reason TEXT NOT NULL,
  previous_minutes INTEGER,
  resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_conflicts_cycle ON schedule_conflicts(cycle_id);
