/** The card of a task on the phone: reading only (T37). */
import type { Workspace } from '../../domain/model';
import { taskFacts } from '../../domain/taskQuery';
import { STATUS_RU, describeTaskEvent, selectTaskHistory } from '../../application/notes';
import { formatDisplayDate as formatRu, formatDisplayMoment } from '../../platform/displayDate';

export interface PhoneTaskReaderProps {
  ws: Workspace;
  taskId: string;
  onClose: () => void;
  onOpenJira?: (key: string) => void;
  /** The message of the last refusal to open the Jira link (R22). */
  jiraError?: string | null;
}

/** The card of the task: the plan, the history, the comments and the notes. */
export function PhoneTaskReader({ ws, taskId, onClose, onOpenJira, jiraError }: PhoneTaskReaderProps) {
  const task = ws.tasks.find((item) => item.id === taskId);
  if (!task) {
    return (
      <section className="phone-task-reader" data-testid="phone-task-reader">
        <p className="muted" data-testid="phone-reader-missing">
          Задача не найдена в локальной копии.
        </p>
        <button type="button" className="btn" data-testid="phone-task-close" onClick={onClose}>
          Закрыть
        </button>
      </section>
    );
  }
  // The card and the registry use the same domain selection: the current
  // cycle, the computed status of a composite parent and its progress (R17).
  const facts = taskFacts(ws, task);
  const status = STATUS_RU[facts.status] ?? facts.status;
  const isComposite = facts.kind === 'composite';
  const owner = isComposite ? facts.leadAnalystName ?? '—' : facts.employeeName ?? 'не назначена';
  const periods =
    facts.periods.length > 0
      ? facts.periods.map((period) => `${formatRu(period.start)} — ${formatRu(period.end)}`).join(', ')
      : isComposite && facts.start && facts.end
        ? `${formatRu(facts.start)} — ${formatRu(facts.end)}`
        : 'не запланирована';
  const history = selectTaskHistory(ws, task.id).map((event) => describeTaskEvent(event, ws));
  const notes = ws.notes.filter(
    (note) => note.subjectId === task.id && note.scope !== 'employee_private',
  );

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
        <dd data-testid="phone-reader-status">{status}</dd>
        <dt>{isComposite ? 'Ведущий аналитик' : 'Исполнитель'}</dt>
        <dd data-testid="phone-reader-owner">{owner}</dd>
        <dt>Тип работы</dt>
        <dd data-testid="phone-reader-worktype">{facts.workTypeName ?? '—'}</dd>
        <dt>Оценка</dt>
        <dd data-testid="phone-reader-estimate">
          {facts.estimateMin ? `${facts.estimateMin} мин` : '—'}
        </dd>
        <dt>Периоды</dt>
        <dd data-testid="phone-reader-periods">{periods}</dd>
        {isComposite ? (
          <>
            <dt>Прогресс</dt>
            <dd data-testid="phone-reader-progress">
              {facts.closedCount} из {facts.totalCount} ({facts.percent}%)
            </dd>
          </>
        ) : null}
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
      {jiraError ? (
        <p className="form-error" role="alert" data-testid="phone-reader-jira-error">
          {jiraError}
        </p>
      ) : null}

      <h4>История</h4>
      {history.length === 0 ? (
        <p className="muted">Изменений ещё не было</p>
      ) : (
        <ul className="phone-reader-history" data-testid="phone-reader-history">
          {history.map((entry) => (
            <li key={entry.id} data-testid={`phone-reader-history-${entry.id}`}>
              <span className="muted">{formatDisplayMoment(entry.at)}</span> · {entry.text}
              {entry.comment ? ` — ${entry.comment}` : ''}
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
