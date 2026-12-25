/** Profile of the selected employee with the tabs of the approved variant 3 (T26). */
import { useMemo, useState } from 'react';
import type { Range, Workspace } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import type { Command, Result } from '../../application/contracts';
import { personView } from '../../application/personView';
import { analyticsView, hours as hoursText } from '../../application/analytics';
import { percentText } from '../../domain/capacityReport';
import { reportFilter } from '../../domain/reportFilter';
import { EmployeeCalendar } from './EmployeeCalendar';
import { EmployeeNotes } from './EmployeeNotes';

export type ProfileTab = 'overview' | 'tasks' | 'calendar' | 'absences' | 'notes' | 'analytics';

export const PROFILE_TABS: Array<{ id: ProfileTab; label: string }> = [
  { id: 'overview', label: 'Обзор' },
  { id: 'tasks', label: 'Задачи' },
  { id: 'calendar', label: 'Календарь' },
  { id: 'absences', label: 'Отсутствия' },
  { id: 'notes', label: 'Заметки' },
  { id: 'analytics', label: 'Аналитика' },
];

export interface ProfileProps {
  ws: Workspace;
  employeeId: string | null;
  range: Range;
  dispatch?: (command: Command) => Promise<Result<{ rev: number }>>;
  onGoToPlanner?: (employeeId: string) => void;
}

function hours(minutes: number): string {
  const value = minutes / 60;
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function initials(name: string): string {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('');
}

export function Profile({ ws, employeeId, range, dispatch, onGoToPlanner }: ProfileProps) {
  const [tab, setTab] = useState<ProfileTab>('overview');
  const view = useMemo(
    () => (employeeId ? personView(ws, employeeId, range) : null),
    [employeeId, range, ws],
  );
  // The analytics of the profile use the same calculation as the dashboard (T31).
  // They are calculated only when the tab is open: notes and absences do not
  // pay for the full report of the employee.
  const analytics = useMemo(
    () =>
      tab === 'analytics' && employeeId
        ? analyticsView(
            ws,
            reportFilter({ from: range.start, to: range.end, employeeIds: [employeeId] }),
          )
        : null,
    [tab, employeeId, range, ws],
  );

  if (!view) {
    return (
      <section className="team-profile" data-testid="team-profile">
        <p className="muted">Выберите сотрудника в списке.</p>
      </section>
    );
  }

  const current = view.tasks.filter((t) => !t.closed);
  const closed = view.tasks.filter((t) => t.closed);
  const nextAbsence = view.absences.find((a) => a.end >= range.start);
  const lastNote = view.notes[0] ?? null;

  return (
    <section className="team-profile" data-testid="team-profile">
      <header className="team-profile-header">
        <span className="team-avatar" style={{ background: view.color }} data-testid="profile-avatar">
          {initials(view.fullName)}
        </span>
        <div className="team-profile-title">
          <h2 data-testid="profile-name">{view.fullName}</h2>
          <span className="muted" data-testid="profile-role">
            {view.roleName}
          </span>
        </div>
        <button
          type="button"
          className="btn"
          data-testid="profile-to-planner"
          onClick={() => onGoToPlanner?.(view.employeeId)}
        >
          В планировщик
        </button>
      </header>

      <nav className="team-tabs" aria-label="Вкладки профиля">
        {PROFILE_TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            className="team-tab"
            aria-selected={tab === item.id}
            data-testid={`profile-tab-${item.id}`}
            onClick={() => setTab(item.id)}
          >
            {item.label}
          </button>
        ))}
      </nav>

      {tab === 'overview' ? (
        <div className="team-profile-body" data-testid="profile-overview">
          <div className="team-load">
            <h3>Загрузка за период</h3>
            <div className="team-load-row">
              <span>По трудозатратам</span>
              <span data-testid="profile-load-hours">
                {hours(view.allocatedMin)} из {hours(view.availableMin)} ч
              </span>
              <span className="team-load-bar">
                <span
                  className="team-load-fill"
                  style={{ width: `${Math.min(100, view.minutesPercent ?? 0)}%` }}
                />
              </span>
              <span data-testid="profile-load-hours-percent">{percentText(view.minutesPercent)}</span>
            </div>
            <div className="team-load-row">
              <span>По длительности</span>
              <span data-testid="profile-load-days">
                {view.plannedDays} из {view.availableDays} дн.
              </span>
              <span className="team-load-bar">
                <span
                  className="team-load-fill"
                  style={{ width: `${Math.min(100, view.durationPercent ?? 0)}%` }}
                />
              </span>
              <span data-testid="profile-load-days-percent">{percentText(view.durationPercent)}</span>
            </div>
          </div>
          <div className="team-days">
            <h3>Плановые часы по дням</h3>
            <div className="team-days-row">
              {view.byDay.map((day) => (
                <span key={day.day} className="team-day" data-testid={`profile-day-${day.day}`}>
                  <span className="team-day-title">{formatRu(day.day)}</span>
                  <span className="team-day-hours">
                    {day.minutes > 0 ? `${hours(day.minutes)} ч` : day.capacity > 0 ? `${hours(day.capacity)} ч` : '—'}
                  </span>
                </span>
              ))}
            </div>
          </div>
          <div className="team-tasks">
            <h3>В работе · {current.length}</h3>
            <table className="calendar-table" data-testid="profile-tasks">
              <thead>
                <tr>
                  <th>Задача</th>
                  <th>Тип работы</th>
                  <th>Плановые сроки</th>
                  <th>Оценка</th>
                  <th>За период</th>
                </tr>
              </thead>
              <tbody>
                {current.map((task) => (
                  <tr key={task.taskId} data-testid={`profile-task-${task.jiraKey ?? task.taskId}`}>
                    <td>
                      {task.jiraKey ? `${task.jiraKey} ` : ''}
                      {task.title}
                    </td>
                    <td>{task.workTypeName ?? '—'}</td>
                    <td>
                      {task.start ? `${formatRu(task.start)} — ${formatRu(task.end ?? task.start)}` : '—'}
                    </td>
                    <td>{task.estimateMin === null ? '—' : `${hours(task.estimateMin)} ч`}</td>
                    <td>{task.minutes > 0 ? `${hours(task.minutes)} ч` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="team-overview-bottom">
            <div>
              <h3>Ближайшее отсутствие</h3>
              {nextAbsence ? (
                <p className="team-card" data-testid="profile-next-absence">
                  {nextAbsence.typeName} · {formatRu(nextAbsence.start)} — {formatRu(nextAbsence.end)}
                  <span className="muted"> · {nextAbsence.days} рабочих дней</span>
                </p>
              ) : (
                <p className="muted">Отсутствий нет.</p>
              )}
            </div>
            <div>
              <h3>Последняя заметка</h3>
              {lastNote ? (
                <p className="team-card" data-testid="profile-last-note">
                  {lastNote.body}
                  <span className="muted"> · Личная заметка</span>
                </p>
              ) : (
                <p className="muted">Заметок нет.</p>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {tab === 'tasks' ? (
        <div className="team-profile-body" data-testid="profile-tasks-tab">
          <h3>Текущие и завершённые задачи</h3>
          <ul className="team-task-list">
            {view.tasks.map((task) => (
              <li key={task.taskId} data-testid={`profile-task-item-${task.jiraKey ?? task.taskId}`}>
                <span>{task.jiraKey ? `${task.jiraKey} ` : ''}</span>
                <span className="team-task-title">{task.title}</span>
                <span className="muted">{task.status}</span>
                <span className="muted">
                  {task.start ? `${formatRu(task.start)} — ${formatRu(task.end ?? task.start)}` : 'Без плана'}
                </span>
              </li>
            ))}
          </ul>
          <p className="muted">Завершённых задач: {closed.length}</p>
        </div>
      ) : null}

      {tab === 'calendar' ? (
        <div className="team-profile-body" data-testid="profile-calendar-tab">
          <h3>Индивидуальное расписание</h3>
          <EmployeeCalendar
            ws={ws}
            employeeId={view.employeeId}
            start={range.start}
            end={range.end}
            plannedByDay={view.plannedByDay}
          />
        </div>
      ) : null}

      {tab === 'absences' ? (
        <div className="team-profile-body" data-testid="profile-absences-tab">
          <h3>Отсутствия</h3>
          {view.absences.length === 0 ? (
            <p className="muted">Отсутствий нет.</p>
          ) : (
            <ul className="team-task-list">
              {view.absences.map((absence) => (
                <li key={absence.id} data-testid={`profile-absence-${absence.id}`}>
                  <span className="team-task-title">{absence.typeName}</span>
                  <span className="muted">
                    {formatRu(absence.start)} — {formatRu(absence.end)} · {absence.days} дн.
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}

      {tab === 'notes' ? (
        <div className="team-profile-body" data-testid="profile-notes-tab">
          <h3>Личные заметки</h3>
          <EmployeeNotes employeeId={view.employeeId} notes={view.notes} dispatch={dispatch} />
        </div>
      ) : null}

      {tab === 'analytics' ? (
        <div className="team-profile-body" data-testid="profile-analytics-tab">
          <h3>Индивидуальные показатели</h3>
          <div className="team-load-row">
            <span>Плановые часы</span>
            <span data-testid="profile-analytics-hours">
              {hoursText(analytics?.load.minutes ?? 0)} из {hoursText(analytics?.load.availableMin ?? 0)} ч
            </span>
            <span data-testid="profile-analytics-hours-percent">
              {percentText(analytics?.load.percent ?? null)}
            </span>
          </div>
          <div className="team-load-row">
            <span>Длительность</span>
            <span data-testid="profile-analytics-days">
              {analytics?.load.days ?? 0} из {analytics?.load.availableDays ?? 0} дн.
            </span>
            <span data-testid="profile-analytics-days-percent">
              {percentText(analytics?.load.dayPercent ?? null)}
            </span>
          </div>
          <div className="team-load-row">
            <span>Пик плана</span>
            <span data-testid="profile-analytics-peak">
              {analytics?.load.peak
                ? `${formatRu(analytics.load.peak.day)} · ${hoursText(analytics.load.peak.minutes)} ч`
                : '—'}
            </span>
          </div>
          <div className="team-load-row">
            <span>Задачи</span>
            <span data-testid="profile-analytics-tasks">
              {analytics?.report.upper.tasks ?? 0} верхнего уровня, {analytics?.report.atomic.tasks ?? 0} атомарных
            </span>
            <span />
          </div>
        </div>
      ) : null}
    </section>
  );
}
