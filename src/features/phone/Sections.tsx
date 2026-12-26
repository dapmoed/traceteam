/** The sections of the phone: tasks, team, analytics and "more" (T37). */
import { useMemo, useState } from 'react';
import { meetingDateOf } from '../../application/meeting';
import type { MeetingSnapshot } from '../../application/meetingSnapshot';
import type { DateOnly, Workspace } from '../../domain/model';
import { addDays } from '../../domain/model';
import {
  hasActiveFilters,
  queryTree,
  taskFacts,
  type RegisterFilters,
} from '../../domain/taskQuery';
import { analyticsView, hours } from '../../application/analytics';
import { percentText } from '../../domain/capacityReport';
import { reportFilter, type ReportFilter } from '../../domain/reportFilter';
import { STATUS_RU, selectEmployeePrivateNotes } from '../../application/notes';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { formatLastSuccess } from './lastSuccess';
import { isValidDateOnly, periodLabel, previousPeriod, startOfWeek } from '../analytics/period';
import { fullDateLabel } from './grid';
import { Filters } from '../analytics/Filters';
import { Totals, WorkTypes } from '../analytics/Totals';
import { Timeline } from '../analytics/Timeline';
import { Workload } from '../analytics/Workload';
import { Deadlines } from '../analytics/Deadlines';
import { Forecast } from '../analytics/Forecast';
import { PlanFact } from '../analytics/PlanFact';
import { MeetingNotes } from '../daily/MeetingNotes';
import '../analytics/analytics.css';

/** The registry of the tasks: the search and the filters, reading only. */
export function PhoneTasks({
  ws,
  search,
  onSearchChange,
  filters,
  onFiltersChange,
  onOpenTask,
}: {
  ws: Workspace;
  /** The query lives in the screen so it survives the card and the sections (R21). */
  search: string;
  onSearchChange: (value: string) => void;
  /** The filters of the computer registry through queryTree (R23). */
  filters: RegisterFilters;
  onFiltersChange: (filters: RegisterFilters) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const rows = useMemo(
    () => queryTree(ws, { search: search.trim() || undefined, filters }),
    [filters, search, ws],
  );
  const employees = ws.employees.filter((employee) => !employee.archivedAt);
  const roles = ws.roles.filter((role) => !role.archivedAt);
  const workTypes = ws.workTypes;
  const statuses: Array<NonNullable<RegisterFilters['status']>> = [
    'open',
    'active',
    'paused',
    'closed',
  ];
  const canReset = hasActiveFilters(filters) || search.trim() !== '';
  const reset = () => {
    onSearchChange('');
    onFiltersChange({ employeeId: null, roleId: null, workTypeId: null, status: null });
  };
  return (
    <section className="phone-tasks" data-testid="phone-tasks">
      <input
        type="search"
        className="phone-search"
        placeholder="Поиск по задачам"
        data-testid="phone-search"
        value={search}
        onChange={(event) => onSearchChange(event.target.value)}
      />
      <div className="phone-registry-filters" data-testid="phone-registry-filters">
        <select
          className="select"
          aria-label="Исполнитель"
          data-testid="phone-registry-filter-employee"
          value={filters.employeeId ?? ''}
          onChange={(event) =>
            onFiltersChange({ ...filters, employeeId: event.target.value || null })
          }
        >
          <option value="">Все исполнители</option>
          {employees.map((employee) => (
            <option key={employee.id} value={employee.id}>
              {employee.fullName}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Роль"
          data-testid="phone-registry-filter-role"
          value={filters.roleId ?? ''}
          onChange={(event) =>
            onFiltersChange({ ...filters, roleId: event.target.value || null })
          }
        >
          <option value="">Все роли</option>
          {roles.map((role) => (
            <option key={role.id} value={role.id}>
              {role.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Тип работы"
          data-testid="phone-registry-filter-worktype"
          value={filters.workTypeId ?? ''}
          onChange={(event) =>
            onFiltersChange({ ...filters, workTypeId: event.target.value || null })
          }
        >
          <option value="">Все типы работ</option>
          {workTypes.map((type) => (
            <option key={type.id} value={type.id}>
              {type.name}
            </option>
          ))}
        </select>
        <select
          className="select"
          aria-label="Статус"
          data-testid="phone-registry-filter-status"
          value={filters.status ?? ''}
          onChange={(event) =>
            onFiltersChange({
              ...filters,
              status: (event.target.value || null) as RegisterFilters['status'],
            })
          }
        >
          <option value="">Все статусы</option>
          {statuses.map((status) => (
            <option key={status} value={status}>
              {STATUS_RU[status] ?? status}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="btn"
          data-testid="phone-registry-filter-reset"
          disabled={!canReset}
          onClick={reset}
        >
          Сбросить
        </button>
      </div>
      {rows.length === 0 ? (
        <p className="muted" data-testid="phone-tasks-empty">
          Задач не найдено
        </p>
      ) : (
        <ul className="phone-task-rows" data-testid="phone-task-rows">
          {rows.map((row) => (
            <li
              key={row.task.id}
              className={`phone-task-row phone-task-row-depth-${row.depth}`}
              data-depth={row.depth}
              data-testid={`phone-registry-row-${row.task.jiraKey ?? row.task.id}`}
            >
              <button
                type="button"
                className="phone-task-link"
                data-testid={`phone-registry-${row.task.jiraKey ?? row.task.id}`}
                onClick={() => onOpenTask(row.task.id)}
              >
                {row.depth > 0 ? '↳ ' : ''}
                {row.task.jiraKey ? `${row.task.jiraKey} · ` : ''}
                {row.task.title}
              </button>
              <span className="muted">
                {STATUS_RU[row.status] ?? row.status} ·{' '}
                {/* The lead of a composite task and the executor of a work are
                    both shown: the rows of the parent and of the child are not
                    alike any more (F14). */}
                {row.kind === 'composite'
                  ? `ведущий: ${row.leadAnalystName ?? 'не назначен'}`
                  : row.employeeName ?? 'без исполнителя'}
              </span>
              {row.context && row.parentTask ? (
                <span className="muted" data-testid={`phone-registry-parent-${row.task.id}`}>
                  В составе: {row.parentTask.jiraKey ? `${row.parentTask.jiraKey} · ` : ''}
                  {row.parentTask.title}
                </span>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The team of the phone: the employees, their load and their notes. */
export function PhoneTeam({
  ws,
  day,
  onToday,
}: {
  ws: Workspace;
  day: DateOnly;
  /** The return to the day of the snapshot (F13). */
  onToday?: () => void;
}) {
  // Один расчёт на день: сумма загрузки и строки по сотрудникам берутся из
  // одного и того же отчёта analyticsView (R28).
  const view = useMemo(
    () => analyticsView(ws, reportFilter({ from: day, to: day })),
    [day, ws],
  );
  const load = view.load;
  const utilizationRows = view.report.utilization;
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
        Общая загрузка за {fullDateLabel(day)}: {load.minutes} мин
      </p>
      {onToday ? (
        <button
          type="button"
          className="btn phone-today-button"
          data-testid="phone-team-today"
          onClick={onToday}
        >
          К дню снимка
        </button>
      ) : null}
    </section>
  );
}

/** The state of the phone analytics lives above the section so it survives the switch (R23). */
export interface PhoneAnalyticsState {
  from: DateOnly;
  to: DateOnly;
  fromDraft: string;
  toDraft: string;
  periodError: string | null;
  compare: boolean;
  filter: ReportFilter;
}

export function phoneAnalyticsDefault(day: DateOnly): PhoneAnalyticsState {
  const from = startOfWeek(day);
  const to = addDays(from, 6);
  return {
    from,
    to,
    fromDraft: from,
    toDraft: to,
    periodError: null,
    compare: false,
    filter: reportFilter({ from, to }),
  };
}

/**
 * The analytics of the phone: the same analyticsView and the same blocks as
 * the computer dashboard for an arbitrary period, the filters and the
 * comparison of the previous period (R23). No export of the desktop.
 */
export function PhoneAnalytics({
  ws,
  state,
  onChange,
}: {
  ws: Workspace;
  state: PhoneAnalyticsState;
  onChange: (next: PhoneAnalyticsState) => void;
}) {
  const { from, to, fromDraft, toDraft, periodError, compare, filter } = state;
  const currentFilter = useMemo<ReportFilter>(
    () => ({ ...filter, from, to }),
    [filter, from, to],
  );
  const base = useMemo(() => previousPeriod(from, to), [from, to]);
  const baseFilter = useMemo<ReportFilter | null>(
    () => (compare ? { ...currentFilter, from: base.from, to: base.to } : null),
    [base, compare, currentFilter],
  );
  const view = useMemo(
    () => analyticsView(ws, currentFilter, baseFilter),
    [baseFilter, currentFilter, ws],
  );
  const shownPeriod = periodLabel(from, to);

  const changePeriod = (nextFrom: string, nextTo: string) => {
    const draft = { ...state, fromDraft: nextFrom, toDraft: nextTo };
    if (!isValidDateOnly(nextFrom) || !isValidDateOnly(nextTo)) {
      onChange({
        ...draft,
        periodError: 'Укажите корректные даты периода — показан последний корректный отчёт.',
      });
      return;
    }
    if (nextFrom > nextTo) {
      onChange({
        ...draft,
        periodError: 'Дата начала не может быть позже даты конца — показан последний корректный отчёт.',
      });
      return;
    }
    onChange({
      ...draft,
      from: nextFrom,
      to: nextTo,
      periodError: null,
      filter: { ...filter, from: nextFrom, to: nextTo },
    });
  };

  const shiftWeek = (days: number) => {
    const nextFrom = addDays(from, days);
    const nextTo = addDays(to, days);
    onChange({
      ...state,
      from: nextFrom,
      to: nextTo,
      fromDraft: nextFrom,
      toDraft: nextTo,
      periodError: null,
      filter: { ...filter, from: nextFrom, to: nextTo },
    });
  };

  return (
    <section className="phone-analytics" data-testid="phone-analytics">
      <h3>Аналитика</h3>
      <div className="phone-analytics-period" data-testid="phone-analytics-period-controls">
        <div className="phone-analytics-period-row">
          <button
            type="button"
            className="btn phone-period-button"
            aria-label="Предыдущая неделя"
            data-testid="phone-analytics-period-prev"
            onClick={() => shiftWeek(-7)}
          >
            ‹
          </button>
          <span className="phone-analytics-period-label" data-testid="phone-analytics-period">
            {shownPeriod}
          </span>
          <button
            type="button"
            className="btn phone-period-button"
            aria-label="Следующая неделя"
            data-testid="phone-analytics-period-next"
            onClick={() => shiftWeek(7)}
          >
            ›
          </button>
        </div>
        <label className="phone-analytics-date">
          <span>Начало периода</span>
          <input
            type="date"
            className="an-date"
            aria-label="Начало периода"
            data-testid="phone-analytics-period-from"
            value={fromDraft}
            onChange={(event) => changePeriod(event.target.value, toDraft)}
          />
        </label>
        <label className="phone-analytics-date">
          <span>Конец периода</span>
          <input
            type="date"
            className="an-date"
            aria-label="Конец периода"
            data-testid="phone-analytics-period-to"
            value={toDraft}
            onChange={(event) => changePeriod(fromDraft, event.target.value)}
          />
        </label>
        {periodError ? (
          <span className="an-period-error" role="alert" data-testid="phone-analytics-period-error">
            {periodError}
          </span>
        ) : null}
      </div>
      <label className="an-compare phone-analytics-compare">
        <select
          className="select"
          aria-label="Сравнение периодов"
          data-testid="phone-analytics-comparison-select"
          value={compare ? 'previous' : 'none'}
          onChange={(event) => onChange({ ...state, compare: event.target.value === 'previous' })}
        >
          <option value="none">Без сравнения</option>
          <option value="previous">
            Сравнить с {formatRu(base.from)} — {formatRu(base.to)}
          </option>
        </select>
      </label>
      <div className="phone-analytics-filters">
        <Filters
          ws={ws}
          filter={currentFilter}
          onChange={(next) => onChange({ ...state, filter: { ...next, from, to } })}
        />
      </div>
      <div className="an-summary phone-analytics-summary">
        <span data-testid="analytics-load-hours">
          Загрузка по часам {hours(view.load.minutes)} из {hours(view.load.availableMin)} ч ·{' '}
          {percentText(view.load.percent)}
        </span>
        <span data-testid="analytics-above-norm">
          Выше нормы {view.load.aboveNorm} из {view.load.employees} сотрудников
        </span>
      </div>
      <Totals ws={ws} view={view} periodText={shownPeriod} />
      <div className="an-grid">
        <Timeline view={view} periodText={shownPeriod} />
        <Workload ws={ws} view={view} />
        <Deadlines view={view} />
        <WorkTypes ws={ws} view={view} />
        <Forecast ws={ws} view={view} />
        <PlanFact view={view} />
      </div>
    </section>
  );
}

function parseSnapshot(raw: string | null): MeetingSnapshot | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as MeetingSnapshot | null;
    if (!parsed || typeof parsed !== 'object' || !parsed.stages || !parsed.statistics) return null;
    return parsed;
  } catch {
    return null;
  }
}

/** The section "more": the history of the dailies, the sync and the settings. */
export function PhoneMore({
  ws,
  lastSuccessAt,
  theme,
  onThemeChange,
  onRefresh,
  onPairAgain,
  busy,
}: {
  ws: Workspace;
  lastSuccessAt: number | null;
  theme: 'system' | 'light' | 'dark';
  onThemeChange: (theme: 'system' | 'light' | 'dark') => void;
  onRefresh: () => void;
  onPairAgain?: () => void;
  busy: boolean;
}) {
  const [showVacations, setShowVacations] = useState(false);
  const [openDailyId, setOpenDailyId] = useState<string | null>(null);
  const meetings = [...ws.meetings].sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  // The unfinished meeting is a draft without a snapshot; the history has a saved final snapshot (R23).
  const drafts = meetings.filter((meeting) => !meeting.finalSnapshotJson);
  const history = meetings.filter((meeting) => Boolean(meeting.finalSnapshotJson));
  const openMeeting = openDailyId ? meetings.find((meeting) => meeting.id === openDailyId) ?? null : null;
  const snapshot = openMeeting ? parseSnapshot(openMeeting.finalSnapshotJson) : null;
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
      {onPairAgain ? (
        <button
          type="button"
          className="btn"
          data-testid="phone-more-pair-again"
          disabled={busy}
          onClick={onPairAgain}
        >
          Сопрячь заново по QR
        </button>
      ) : null}

      <h4>Незавершённые дейли</h4>
      {drafts.length === 0 ? (
        <p className="muted" data-testid="phone-daily-drafts-empty">
          Незавершённых дейли нет
        </p>
      ) : (
        <ul className="phone-daily-drafts" data-testid="phone-daily-drafts">
          {drafts.map((meeting) => (
            <li key={meeting.id} data-testid={`phone-daily-draft-${meeting.id}`}>
              <span>{formatRu(meetingDateOf(meeting, meeting.startedAt.slice(0, 10)))}</span>
              <span className="muted">{meeting.notes ?? 'без заметок'}</span>
            </li>
          ))}
        </ul>
      )}

      <h4>История дейли</h4>
      {history.length === 0 ? (
        <p className="muted" data-testid="phone-dailies-empty">
          Завершённых дейли пока нет
        </p>
      ) : (
        <ul className="phone-dailies" data-testid="phone-dailies">
          {history.map((meeting) => (
            <li key={meeting.id}>
              <button
                type="button"
                className="btn phone-daily-open"
                data-testid={`phone-daily-open-${meeting.id}`}
                onClick={() => setOpenDailyId(meeting.id)}
              >
                {formatRu(meetingDateOf(meeting, meeting.startedAt.slice(0, 10)))}
              </button>
              <span className="muted">{meeting.notes ?? 'без заметок'}</span>
            </li>
          ))}
        </ul>
      )}

      {openDailyId ? (
        <section className="phone-daily-snapshot" data-testid="phone-daily-snapshot">
          <div className="phone-daily-snapshot-head">
            <h4>Сохранённый итог</h4>
            <button
              type="button"
              className="btn"
              data-testid="phone-daily-close"
              onClick={() => setOpenDailyId(null)}
            >
              Закрыть
            </button>
          </div>
          {snapshot ? (
            <MeetingNotes snapshot={snapshot} />
          ) : (
            <p className="muted" role="alert" data-testid="phone-daily-missing">
              Снимок встречи недоступен.
            </p>
          )}
        </section>
      ) : null}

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
