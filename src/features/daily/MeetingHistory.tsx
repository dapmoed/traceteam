/** History of the finished daily meetings (T28). */
import { useMemo, useState } from 'react';
import type { Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { MeetingSnapshot } from '../../application/meetingSnapshot';
import { meetingDateOf } from '../../application/meeting';
import { MeetingNotes } from './MeetingNotes';

export interface MeetingHistoryProps {
  ws: Workspace;
}

function snapshotOf(ws: Workspace, id: string): MeetingSnapshot | null {
  const meeting = ws.meetings.find((m) => m.id === id);
  if (!meeting?.finalSnapshotJson) return null;
  try {
    return JSON.parse(meeting.finalSnapshotJson) as MeetingSnapshot;
  } catch {
    return null;
  }
}

export function MeetingHistory({ ws }: MeetingHistoryProps) {
  const meetings = useMemo(
    () => [...ws.meetings].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1)),
    [ws.meetings],
  );
  const [openId, setOpenId] = useState<string | null>(null);
  const snapshot = openId ? snapshotOf(ws, openId) : null;

  return (
    <section className="meeting-history" data-testid="meeting-history">
      <h3>История встреч</h3>
      {meetings.length === 0 ? (
        <p className="muted" data-testid="meeting-history-empty">
          Завершённых встреч пока нет.
        </p>
      ) : (
        <ul className="meeting-history-list">
          {meetings.map((meeting) => (
            <li key={meeting.id}>
              <button
                type="button"
                className="btn btn-ghost"
                data-testid={`meeting-history-${meeting.id}`}
                onClick={() => setOpenId(meeting.id)}
              >
                {formatRu(meetingDateOf(meeting, meeting.startedAt.slice(0, 10)))}
                {meeting.endedAt ? ' · завершена' : ' · в работе'}
              </button>
            </li>
          ))}
        </ul>
      )}
      {snapshot ? <MeetingNotes snapshot={snapshot} /> : null}
    </section>
  );
}
