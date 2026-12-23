-- 004_meetings: daily meeting, agenda, notes and agreed deadline changes.
CREATE TABLE IF NOT EXISTS meetings (
  id TEXT PRIMARY KEY,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  previous_end TEXT,
  stage INTEGER NOT NULL DEFAULT 1,
  cursor_id TEXT,
  notes TEXT,
  final_snapshot_json TEXT
);

CREATE TABLE IF NOT EXISTS agenda_items (
  meeting_id TEXT NOT NULL REFERENCES meetings(id) ON DELETE RESTRICT,
  stage INTEGER NOT NULL,
  subject_kind TEXT NOT NULL,
  subject_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  discussed_at TEXT,
  skipped_reason TEXT,
  PRIMARY KEY (meeting_id, stage, subject_kind, subject_id)
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL CHECK (scope IN ('task', 'employee_private', 'meeting')),
  subject_id TEXT NOT NULL,
  meeting_id TEXT REFERENCES meetings(id) ON DELETE RESTRICT,
  body TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_notes_subject ON notes(scope, subject_id);
CREATE INDEX IF NOT EXISTS idx_notes_meeting ON notes(meeting_id);

CREATE TABLE IF NOT EXISTS deadline_changes (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE RESTRICT,
  old_day TEXT NOT NULL,
  new_day TEXT NOT NULL,
  comment TEXT,
  event_id TEXT NOT NULL UNIQUE
);
CREATE INDEX IF NOT EXISTS idx_deadline_changes_task ON deadline_changes(task_id);
