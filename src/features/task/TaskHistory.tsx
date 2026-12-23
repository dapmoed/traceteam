/** Task change history tab (T21): local events of the selected work and its parent. */
import { useMemo } from 'react';
import type { Workspace } from '../../domain/model';
import { describeTaskEvent, selectTaskHistory, taskShortLabel } from '../../application/notes';
import { formatDisplayTimestamp as formatNoteTime } from '../../platform/displayDate';

export interface TaskHistoryProps {
  ws: Workspace;
  taskId: string;
  parentId?: string | null;
  /** Optional heading override for the main group. */
  title?: string;
}

function HistoryGroup({ ws, taskId, title }: { ws: Workspace; taskId: string; title: string }) {
  const entries = useMemo(() => selectTaskHistory(ws, taskId).map((ev) => describeTaskEvent(ev, ws)).reverse(), [ws, taskId]);
  return (
    <div className="task-history-group" data-testid={`task-history-group-${taskId}`}>
      <h4>{title}</h4>
      {entries.length === 0 ? (
        <p className="muted" data-testid={`task-history-empty-${taskId}`}>
          Событий пока нет
        </p>
      ) : (
        <ul className="task-history-list" data-testid={`task-history-list-${taskId}`}>
          {entries.map((entry) => (
            <li key={entry.id} className="task-history-item" data-testid={`history-event-${entry.id}`} data-event-type={entry.type}>
              <span className="task-history-time">{formatNoteTime(entry.at)}</span>
              <span className="task-history-text">{entry.text}</span>
              {entry.comment ? (
                <span className="task-history-comment" data-testid={`history-comment-${entry.id}`}>
                  Комментарий: {entry.comment}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function TaskHistory({ ws, taskId, parentId, title }: TaskHistoryProps) {
  const task = ws.tasks.find((t) => t.id === taskId);
  const parent = parentId && parentId !== taskId ? ws.tasks.find((t) => t.id === parentId) : undefined;
  const includeParent = Boolean(parent);
  return (
    <section className="task-history" data-testid="task-history">
      <HistoryGroup ws={ws} taskId={taskId} title={title ?? `История работы${task ? ` ${taskShortLabel(task)}` : ''}`} />
      {includeParent && parent ? (
        <HistoryGroup ws={ws} taskId={parent.id} title={`История задачи ${taskShortLabel(parent)}`} />
      ) : null}
    </section>
  );
}
