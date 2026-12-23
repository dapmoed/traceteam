/** The plan of the phone: two months, a week and the calendar of an employee (T37). */
import { useMemo } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import {
  VIEW_LABELS,
  barsOf,
  daysOf,
  employeeBars,
  mondayOf,
  monthLabel,
  rowsOf,
  tasksOn,
  twoMonthsRange,
  weekdayOf,
  weeksOf,
  type PhoneBar,
  type PhoneView,
} from './grid';

export interface PhonePlannerProps {
  ws: Workspace;
  view: PhoneView;
  day: DateOnly;
  employeeId: string | null;
  onViewChange: (view: PhoneView) => void;
  onDayChange: (day: DateOnly) => void;
  onEmployeeChange: (employeeId: string) => void;
  onOpenTask: (taskId: string) => void;
}

export function PhonePlanner({
  ws,
  view,
  day,
  employeeId,
  onViewChange,
  onDayChange,
  onEmployeeChange,
  onOpenTask,
}: PhonePlannerProps) {
  const range = useMemo(() => {
    if (view === 'week') {
      const from = mondayOf(day);
      return { from, to: daysOf(from, from)[0] ? shiftDays(from, 6) : from };
    }
    if (view === 'employee') return twoMonthsRange(day);
    return twoMonthsRange(day);
  }, [day, view]);

  const days = useMemo(() => daysOf(range.from, range.to), [range.from, range.to]);
  const bars = useMemo(() => barsOf(ws, range.from, range.to), [range.from, range.to, ws]);
  const rows = useMemo(() => rowsOf(ws, bars), [bars, ws]);
  const selected = useMemo(
    () => (employeeId ? tasksOn(ws, employeeId, day) : []),
    [day, employeeId, ws],
  );

  return (
    <section className="phone-planner" data-testid="phone-planner">
      <div className="phone-view-switch" role="tablist" aria-label="Представление плана">
        {(Object.keys(VIEW_LABELS) as PhoneView[]).map((item) => (
          <button
            key={item}
            type="button"
            role="tab"
            aria-selected={item === view}
            className={`phone-view-button${item === view ? ' is-active' : ''}`}
            data-testid={`phone-view-${item}`}
            onClick={() => onViewChange(item)}
          >
            {VIEW_LABELS[item]}
          </button>
        ))}
      </div>

      <p className="phone-selected" data-testid="phone-selected">
        {employeeId
          ? `${ws.employees.find((employee) => employee.id === employeeId)?.fullName ?? ''} · ${monthLabel(day)}`
          : 'Выберите сотрудника и дату'}
      </p>

      {view === 'employee' ? (
        <EmployeeCalendar
          ws={ws}
          day={day}
          employeeId={employeeId}
          onDayChange={onDayChange}
        />
      ) : view === 'week' ? (
        <WeekGrid
          ws={ws}
          days={days}
          bars={bars}
          day={day}
          onDayChange={onDayChange}
          onOpenTask={onOpenTask}
        />
      ) : (
        <TwoMonthsGrid
          days={days}
          rows={rows}
          day={day}
          employeeId={employeeId}
          onDayChange={onDayChange}
          onEmployeeChange={onEmployeeChange}
        />
      )}

      <div className="phone-task-list" data-testid="phone-day-tasks">
        <h3>Задачи на {monthLabel(day)}</h3>
        {selected.length === 0 ? (
          <p className="muted" data-testid="phone-day-tasks-empty">
            На выбранный день задач нет
          </p>
        ) : (
          <ul>
            {selected.map((bar) => (
              <li key={`${bar.taskId}-${bar.start}`}>
                <button
                  type="button"
                  className="phone-task-link"
                  data-testid={`phone-task-${bar.jiraKey}`}
                  onClick={() => onOpenTask(bar.taskId)}
                >
                  {bar.jiraKey} · {bar.title}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

function shiftDays(day: DateOnly, offset: number): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** The grid of two months: the whole team, the dates are signed on Mondays. */
function TwoMonthsGrid({
  days,
  rows,
  day,
  employeeId,
  onDayChange,
  onEmployeeChange,
}: {
  days: DateOnly[];
  rows: Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }>;
  day: DateOnly;
  employeeId: string | null;
  onDayChange: (day: DateOnly) => void;
  onEmployeeChange: (employeeId: string) => void;
}) {
  const weeks = useMemo(() => weeksOf(days), [days]);
  return (
    <div className="phone-months" data-testid="phone-months">
      <div className="phone-months-head">
        {weeks.map((week, index) => (
          <span key={index} className="phone-month-head">
            {week[0] ? monthLabel(week[0]) : ''}
          </span>
        ))}
      </div>
      {rows.map((row) => (
        <div key={row.employeeId} className="phone-months-row">
          <button
            type="button"
            className={`phone-employee${employeeId === row.employeeId ? ' is-active' : ''}`}
            data-testid={`phone-employee-${row.employeeId}`}
            onClick={() => onEmployeeChange(row.employeeId)}
          >
            {row.name}
          </button>
          <div className="phone-months-track">
            {days.map((item) => (
              <button
                key={item}
                type="button"
                className={`phone-day${item === day ? ' is-selected' : ''}`}
                data-testid={`phone-day-${row.employeeId}-${item}`}
                onClick={() => onDayChange(item)}
                aria-label={item}
              />
            ))}
            {/* The narrow bars of the two months view do not catch the taps:
                the task is opened by the list under the grid. */}
            {row.bars.map((bar) => (
              <span
                key={`${bar.taskId}-${bar.start}`}
                className="phone-bar"
                style={{
                  left: `${positionOf(bar.start, days) * 100}%`,
                  width: `${widthOf(bar, days) * 100}%`,
                  top: `${bar.row * 16}px`,
                  background: row.color,
                }}
                data-testid={`phone-bar-${bar.jiraKey}`}
              >
                {bar.jiraKey}
              </span>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The grid of the week: seven days, the names and the keys of the tasks. */
function WeekGrid({
  ws,
  days,
  bars,
  day,
  onDayChange,
  onOpenTask,
}: {
  ws: Workspace;
  days: DateOnly[];
  bars: PhoneBar[];
  day: DateOnly;
  onDayChange: (day: DateOnly) => void;
  onOpenTask: (taskId: string) => void;
}) {
  const employees = ws.employees.filter((employee) =>
    bars.some((bar) => bar.employeeId === employee.id),
  );
  const rows = Math.max(1, ...bars.map((bar) => bar.row + 1));
  return (
    <div className="phone-week" data-testid="phone-week" style={{ ['--phone-week-rows' as string]: rows }}>
      <div className="phone-week-head">
        {days.map((item) => (
          <button
            key={item}
            type="button"
            className={`phone-week-day${item === day ? ' is-selected' : ''}`}
            data-testid={`phone-week-day-${item}`}
            onClick={() => onDayChange(item)}
          >
            <span>{weekdayOf(item)}</span>
            <span>{item.slice(8)}</span>
          </button>
        ))}
      </div>
      {employees.map((employee) => (
        <div key={employee.id} className="phone-week-row" data-testid={`phone-week-row-${employee.id}`}>
          <span className="phone-week-name">
            {employee.fullName} · {ws.roles.find((role) => role.id === employee.roleId)?.name ?? ''}
          </span>
          <div className="phone-week-bars">
            {bars
              .filter((bar) => bar.employeeId === employee.id)
              .map((bar) => (
                <button
                  key={`${bar.taskId}-${bar.start}`}
                  type="button"
                  className="phone-week-bar"
                  style={{
                    left: `${positionOf(bar.start, days) * 100}%`,
                    width: `${widthOf(bar, days) * 100}%`,
                    top: `${bar.row * 20}px`,
                    background: employee.color,
                  }}
                  data-testid={`phone-week-bar-${bar.jiraKey}`}
                  onClick={() => onOpenTask(bar.taskId)}
                >
                  {bar.jiraKey}
                </button>
              ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** The calendar of one employee for two months. */
function EmployeeCalendar({
  ws,
  day,
  employeeId,
  onDayChange,
}: {
  ws: Workspace;
  day: DateOnly;
  employeeId: string | null;
  onDayChange: (day: DateOnly) => void;
}) {
  const range = useMemo(() => twoMonthsRange(day), [day]);
  const days = useMemo(() => daysOf(range.from, range.to), [range.from, range.to]);
  const weeks = useMemo(() => weeksOf(days), [days]);
  const bars = useMemo(
    () => (employeeId ? employeeBars(ws, employeeId, range.from, range.to) : []),
    [employeeId, range.from, range.to, ws],
  );
  return (
    <div className="phone-calendar" data-testid="phone-calendar">
      <div className="phone-calendar-head">
        {weeks.map((week, index) => (
          <span key={index} className="phone-calendar-month">
            {week[0] ? monthLabel(week[0]) : ''}
          </span>
        ))}
      </div>
      <div className="phone-calendar-grid">
        {days.map((item) => {
          const count = bars.filter((bar) => bar.start <= item && bar.end >= item).length;
          return (
            <button
              key={item}
              type="button"
              className={`phone-calendar-day${item === day ? ' is-selected' : ''}${count > 0 ? ' has-work' : ''}`}
              data-testid={`phone-calendar-day-${item}`}
              onClick={() => onDayChange(item)}
            >
              {item.slice(8)}
              {count > 0 ? <span className="phone-calendar-count">{count}</span> : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function positionOf(day: DateOnly, days: DateOnly[]): number {
  const index = days.indexOf(day);
  if (index >= 0) return index / Math.max(1, days.length);
  const first = new Date(`${days[0]}T00:00:00Z`).getTime();
  const target = new Date(`${day}T00:00:00Z`).getTime();
  return Math.max(0, Math.min(1, (target - first) / (days.length * 86_400_000)));
}

function widthOf(bar: PhoneBar, days: DateOnly[]): number {
  const start = positionOf(bar.start, days);
  const end = positionOf(bar.end, days);
  return Math.max(0.02, end - start + 1 / Math.max(1, days.length));
}
