-- 005_meeting_day: local calendar day fixed at the meeting start (R10).
-- Old drafts keep NULL and are read through the local day of their started_at.
ALTER TABLE meetings ADD COLUMN meeting_day TEXT;
