/** The card of a task on the phone: reading only (T37). */
import type { Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';

export interface PhoneTaskReaderProps {
  ws: Workspace;
  taskId: string;
  onClose: () => void;
  onOpenJira?: (key: string) => void;
}

/** The card of the task: the plan, the history, the comments and the notes. */
export function PhoneTaskReader({ ws, taskId, onClose, onOpenJira }: PhoneTaskReaderProps) {
  const task = ws.tasks.find((item) => item.id === taskId);
  if (!task) {
    return (
      <section className="phone-task-reader" data-testid="phone-task-reader">
        <p className="muted">Задача не найдена в локальной копии.</p>
        <button type="button" className="btn" data-testid="phone-task-close" onClick={onClose}>
          Закрыть
        </button>
      </section>
    );
  }
  const atomic = ws.atomics.find((item) => item.taskId === task.id);
  const cycle = ws.cycles.find((item) => item.taskId === task.id);
  const events = ws.events
    .filter((event) => event.entityId === task.id)
    .sort((a, b) => (a.at < b.at ? -1 : 1));
  const notes = ws.notes.filter(
    (note) => note.subjectId === task.id && note.scope !== 'employee_private',
  );
  const employee = ws.employees.find((item) => item.id === cycle?.employeeId);
  const workType = ws.workTypes.find((item) => item.id === atomic?.workTypeId);

  return (
    <section className="phone-task-reader" data-testid="phone-task-reader">
      <header className="phone-reader-head">
        <h3 data-testid="phone-reader-title">
          {task.jiraKey ? `${task.jiraKey} · ` : ''}
          {task.title}
        </h3>
        <button type="button" className="btn" data-testid="phone-task-close" onClick={onClose}>
          Закрыть
        </button>
      </header>
      {task.description ? (
        <p data-testid="phone-reader-description">{task.description}</p>
      ) : null}
      <dl className="phone-reader-facts">
        <dt>Статус</dt>
        <dd data-testid="phone-reader-status">{atomic?.status ?? '—'}</dd>
        <dt>Исполнитель</dt>
        <dd data-testid="phone-reader-owner">{employee?.fullName ?? 'не назначена'}</dd>
        <dt>Тип работы</dt>
        <dd>{workType?.name ?? '—'}</dd>
        <dt>Оценка</dt>
        <dd>{cycle?.estimateMin ? `${cycle.estimateMin} мин` : '—'}</dd>
        <dt>Периоды</dt>
        <dd data-testid="phone-reader-periods">
          {cycle && cycle.periods.length > 0
            ? cycle.periods.map((period) => `${period.start} — ${period.end}`).join(', ')
            : 'не запланирована'}
        </dd>
      </dl>
      {task.jiraKey && onOpenJira ? (
        <button
          type="button"
          className="btn"
          data-testid="phone-reader-jira"
          onClick={() => onOpenJira(task.jiraKey as string)}
        >
          Открыть {task.jiraKey} в Jira
        </button>
      ) : null}

      <h4>История</h4>
      {events.length === 0 ? (
        <p className="muted">Изменений ещё не было</p>
      ) : (
        <ul className="phone-reader-history" data-testid="phone-reader-history">
          {events.map((event) => (
            <li key={event.id}>
              <span className="muted">{formatRu(event.at)}</span> · {event.type}
              {event.comment ? ` — ${event.comment}` : ''}
            </li>
          ))}
        </ul>
      )}

      <h4>Заметки и комментарии</h4>
      {notes.length === 0 ? (
        <p className="muted">Заметок нет</p>
      ) : (
        <ul className="phone-reader-notes" data-testid="phone-reader-notes">
          {notes.map((note) => (
            <li key={note.id}>{note.body}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
