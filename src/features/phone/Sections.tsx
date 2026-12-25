/** The sections of the phone: tasks, team, analytics and "more" (T37). */
import { useMemo, useState } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import { queryTree, taskFacts } from '../../domain/taskQuery';
import { analyticsView, formatSignedHours } from '../../application/analytics';
import { percentText } from '../../domain/capacityReport';
import { reportFilter } from '../../domain/reportFilter';
import { utilization } from '../../domain/allocation';
import { effectiveCalendar } from '../../domain/calendar';
import { selectEmployeePrivateNotes } from '../../application/notes';
import { formatLastSuccess } from './lastSuccess';

/** The registry of the tasks: the search and the filters, reading only. */
export function PhoneTasks({
  ws,
  onOpenTask,
}: {
  ws: Workspace;
  onOpenTask: (taskId: string) => void;
}) {
  const [search, setSearch] = useState('');
  const rows = useMemo(
    () => queryTree(ws, { search: search.trim() || undefined }),
    [search, ws],
  );
  return (
    <section className="phone-tasks" data-testid="phone-tasks">
      <input
        type="search"
        className="phone-search"
        placeholder="Поиск по задачам"
        data-testid="phone-search"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {rows.length === 0 ? (
        <p className="muted" data-testid="phone-tasks-empty">
          Задач не найдено
        </p>
      ) : (
        <ul className="phone-task-rows" data-testid="phone-task-rows">
          {rows.map((row) => (
            <li key={row.task.id}>
              <button
                type="button"
                className="phone-task-link"
                data-testid={`phone-registry-${row.task.jiraKey ?? row.task.id}`}
                onClick={() => onOpenTask(row.task.id)}
              >
                {row.task.jiraKey ? `${row.task.jiraKey} · ` : ''}
                {row.task.title}
              </button>
              <span className="muted">
                {row.status} · {row.employeeName ?? 'без исполнителя'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The team of the phone: the employees, their load and their notes. */
export function PhoneTeam({ ws, day }: { ws: Workspace; day: DateOnly }) {
  const load = useMemo(() => {
    const filter = reportFilter({ from: day, to: day });
    return analyticsView(ws, filter).load;
  }, [day, ws]);
  const utilizationRows = useMemo(
    () => utilization(ws, reportFilter({ from: day, to: day }), effectiveCalendar(ws)),
    [day, ws],
  );
  return (
    <section className="phone-team" data-testid="phone-team">
      <h3>Команда</h3>
      <ul className="phone-team-list" data-testid="phone-team-list">
        {ws.employees.map((employee) => {
          const notes = selectEmployeePrivateNotes(ws, employee.id);
          const row = utilizationRows.find((item) => item.employeeId === employee.id);
          return (
            <li key={employee.id} data-testid={`phone-team-${employee.id}`}>
              <span className="phone-team-name">{employee.fullName}</span>
              <span className="muted">
                {ws.roles.find((role) => role.id === employee.roleId)?.name ?? ''}
                {row ? ` · загрузка ${percentText(row.minutesPercent)}` : ''}
              </span>
              {notes.length > 0 ? (
                <ul className="phone-team-notes" data-testid={`phone-team-notes-${employee.id}`}>
                  {notes.map((note) => (
                    <li
                      key={note.id}
                      className="phone-team-note"
                      data-testid={`phone-team-note-${employee.id}-${note.id}`}
                    >
                      {note.body}
                    </li>
                  ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="muted" data-testid="phone-team-load">
        Общая загрузка за день: {load.minutes} мин
      </p>
    </section>
  );
}

/** The analytics of the phone: the same numbers as on the computer. */
export function PhoneAnalytics({
  ws,
  from,
  to,
  baseFrom,
  baseTo,
}: {
  ws: Workspace;
  from: DateOnly;
  to: DateOnly;
  baseFrom: DateOnly;
  baseTo: DateOnly;
}) {
  const view = useMemo(() => {
    const filter = reportFilter({ from, to });
    const base = reportFilter({ from: baseFrom, to: baseTo });
    return analyticsView(ws, filter, base);
  }, [baseFrom, baseTo, from, to, ws]);
  return (
    <section className="phone-analytics" data-testid="phone-analytics">
      <h3>Аналитика</h3>
      <p data-testid="phone-analytics-load">
        Загрузка: {view.load.minutes} мин · доступно {view.load.availableMin} мин ·{' '}
        {percentText(view.load.percent)}
      </p>
      <p data-testid="phone-analytics-deadlines">
        Соблюдение сроков: {view.deadlines.onTimeCurrent} из {view.deadlines.closedCount}
      </p>
      {view.comparison ? (
        <p data-testid="phone-analytics-comparison">
          Сравнение с прошлым периодом: {formatSignedHours(view.comparison.upperHoursDelta)} ч
        </p>
      ) : null}
    </section>
  );
}

/** The section "more": the history of the dailies, the sync and the settings. */
export function PhoneMore({
  ws,
  lastSuccessAt,
  theme,
  onThemeChange,
  onRefresh,
  busy,
}: {
  ws: Workspace;
  lastSuccessAt: number | null;
  theme: 'system' | 'light' | 'dark';
  onThemeChange: (theme: 'system' | 'light' | 'dark') => void;
  onRefresh: () => void;
  busy: boolean;
}) {
  const [showVacations, setShowVacations] = useState(false);
  const meetings = [...ws.meetings].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  return (
    <section className="phone-more" data-testid="phone-more">
      <h3>Ещё</h3>
      <p className="muted" data-testid="phone-more-sync">
        Последний успешный обмен: {formatLastSuccess(lastSuccessAt)}
      </p>
      <button
        type="button"
        className="btn"
        data-testid="phone-more-refresh"
        disabled={busy}
        onClick={onRefresh}
      >
        Обновить копию
      </button>

      <h4>История дейли</h4>
      {meetings.length === 0 ? (
        <p className="muted">Дейли ещё не проводились</p>
      ) : (
        <ul className="phone-dailies" data-testid="phone-dailies">
          {meetings.map((meeting) => (
            <li key={meeting.id}>
              <span>{meeting.startedAt.slice(0, 10)}</span>
              <span className="muted">{meeting.notes ?? 'без заметок'}</span>
            </li>
          ))}
        </ul>
      )}

      <h4>Отпуска</h4>
      <button
        type="button"
        className="btn"
        data-testid="phone-more-vacations"
        onClick={() => setShowVacations((value) => !value)}
      >
        {showVacations ? 'Скрыть отпуска' : 'Показать отпуска'}
      </button>
      {showVacations ? (
        <ul className="phone-vacations" data-testid="phone-vacations">
          {ws.calendar.absences.map((absence) => (
            <li key={absence.id}>
              <span>{ws.employees.find((employee) => employee.id === absence.employeeId)?.fullName ?? ''}</span>
              <span className="muted">
                {absence.start} — {absence.end} · {absence.comment}
              </span>
            </li>
          ))}
        </ul>
      ) : null}

      <h4>Тема</h4>
      <div className="phone-theme" role="group" aria-label="Тема оформления">
        {(['system', 'light', 'dark'] as const).map((item) => (
          <button
            key={item}
            type="button"
            className={`phone-theme-button${theme === item ? ' is-active' : ''}`}
            data-testid={`phone-theme-${item}`}
            onClick={() => onThemeChange(item)}
          >
            {item === 'system' ? 'Как в системе' : item === 'light' ? 'Светлая' : 'Тёмная'}
          </button>
        ))}
      </div>
    </section>
  );
}

/** The facts of the task for the phone: the status and the estimate. */
export function phoneTaskFacts(ws: Workspace, taskId: string): string {
  const task = ws.tasks.find((item) => item.id === taskId);
  if (!task) return '';
  const facts = taskFacts(ws, task);
  return `${facts.status} · ${facts.estimateMin ? `${facts.estimateMin} мин` : '—'}`;
}
