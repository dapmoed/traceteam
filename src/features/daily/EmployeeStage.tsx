/** Second stage of the daily: the work of every other employee (T27). */
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { EmployeeGroup, Meeting } from '../../application/meeting';

export interface EmployeeStageProps {
  meeting: Meeting;
  groups: EmployeeGroup[];
  hiddenTotal: number;
  onOpenTask: (taskId: string) => void;
  locked?: boolean;
  activeNoteEmployeeId?: string | null;
  onOpenPrivateNote?: (employeeId: string) => void;
}

const STATUS_LABEL: Record<string, string> = {
  open: 'Открыта',
  active: 'В работе',
  paused: 'На паузе',
  closed: 'Закрыта',
};

export function EmployeeStage({
  meeting,
  groups,
  hiddenTotal,
  onOpenTask,
  locked = false,
  activeNoteEmployeeId = null,
  onOpenPrivateNote,
}: EmployeeStageProps) {
  return (
    <div className="daily-blocks" data-testid="daily-employee-stage">
      {groups.length === 0 ? (
        <p className="muted" data-testid="daily-empty">
          Нет задач и отсутствий.
        </p>
      ) : null}
      {hiddenTotal > 0 ? (
        <p className="muted" data-testid="daily-hidden-count">
          Скрыто строк: {hiddenTotal}
        </p>
      ) : null}
      {groups.map((group) => (
        <section key={group.employeeId} className="daily-block" data-testid={`daily-group-${group.employeeId}`}>
          <div className="daily-block-head">
            <h3 className="daily-block-title">
              {group.employeeName} <span className="muted">{group.roleName}</span>
            </h3>
            {onOpenPrivateNote ? (
              <button
                type="button"
                className="btn btn-ghost"
                data-testid={`daily-private-note-${group.employeeId}`}
                aria-expanded={activeNoteEmployeeId === group.employeeId}
                disabled={locked}
                onClick={() => onOpenPrivateNote(group.employeeId)}
              >
                {activeNoteEmployeeId === group.employeeId ? 'Скрыть личную заметку' : 'Личная заметка'}
              </button>
            ) : null}
          </div>
          {group.absence ? (
            <p className="daily-absence" data-testid={`daily-absence-${group.employeeId}`}>
              {group.absence.typeName} · {formatRu(group.absence.start)} — {formatRu(group.absence.end)}
            </p>
          ) : null}
          <table className="calendar-table">
            <thead>
              <tr>
                <th>Задача</th>
                <th>Тип</th>
                <th>Статус</th>
                <th>Сроки</th>
                <th>Отметка</th>
              </tr>
            </thead>
            <tbody>
              {group.items.map((item) => (
                <tr
                  key={item.taskId}
                  data-testid={`daily-item-${item.jiraKey ?? item.taskId}`}
                  className={item.hidden ? 'is-hidden' : undefined}
                  hidden={item.hidden}
                >
                  <td>
                    <button type="button" className="btn btn-ghost daily-title-button" disabled={locked} onClick={() => onOpenTask(item.taskId)}>
                      {item.jiraKey ? `${item.jiraKey} ` : ''}
                      {item.title}
                    </button>
                  </td>
                  <td>{item.kind === 'standalone' ? 'Самостоятельная' : 'Подзадача'}</td>
                  <td>{STATUS_LABEL[item.status] ?? item.status}</td>
                  <td>{item.start ? `${formatRu(item.start)} — ${formatRu(item.end ?? item.start)}` : 'Без плана'}</td>
                  <td>{item.discussedParent ? 'Обсудили основную задачу' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {group.hiddenCount > 0 ? (
            <p className="muted">Скрыто строк сотрудника: {group.hiddenCount}</p>
          ) : null}
        </section>
      ))}
      <p className="muted">Встреча: {formatRu(meeting.date)}</p>
    </div>
  );
}
