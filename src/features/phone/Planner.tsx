/** The plan of the phone: two months, a week and the calendar of an employee (T37). */
import { useMemo } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import {
  VIEW_LABELS,
  WEEKDAYS,
  barsOf,
  daysOf,
  fullDateLabel,
  lanesOf,
  mondayOf,
  monthEndOf,
  monthGrid,
  monthLabel,
  monthSegments,
  monthTitle,
  monthsOf,
  periodLabel,
  rowsOf,
  shiftDays,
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
  /** The anchor of the visible interval: changing it does not change the chosen day (R16). */
  anchor: DateOnly;
  /** The working day of the snapshot for the return button (R16). */
  snapshotDay: DateOnly;
  employeeId: string | null;
  onViewChange: (view: PhoneView) => void;
  onDayChange: (day: DateOnly) => void;
  /** A tap on a day of an employee row chooses the employee and the day together (R20). */
  onPickDay: (employeeId: string, day: DateOnly) => void;
  onShiftPeriod: (direction: -1 | 1) => void;
  onToday: () => void;
  onEmployeeChange: (employeeId: string) => void;
  onOpenTask: (taskId: string) => void;
}

export function PhonePlanner({
  ws,
  view,
  day,
  anchor,
  snapshotDay,
  employeeId,
  onViewChange,
  onDayChange,
  onPickDay,
  onShiftPeriod,
  onToday,
  onEmployeeChange,
  onOpenTask,
}: PhonePlannerProps) {
  const monthRange = useMemo(() => {
    const months = monthsOf(anchor);
    return { from: months[0], to: monthEndOf(months[1]) };
  }, [anchor]);

  const range = useMemo(() => {
    if (view === 'week') {
      const from = mondayOf(anchor);
      return { from, to: shiftDays(from, 6) };
    }
    if (view === 'employee') return monthRange;
    return twoMonthsRange(anchor);
  }, [anchor, monthRange, view]);

  const days = useMemo(
    () => (view === 'employee' ? [] : daysOf(range.from, range.to)),
    [range.from, range.to, view],
  );
  // Полосы видимого интервала строятся один раз на его смену: выбор дня и
  // переключение вида фильтруют уже готовый список (R28).
  const bars = useMemo(() => barsOf(ws, range.from, range.to), [range.from, range.to, ws]);
  const rows = useMemo(
    () => (view === 'twoMonths' ? rowsOf(ws, bars) : []),
    [bars, view, ws],
  );
  const calendarBars = useMemo(
    () =>
      view === 'employee' && employeeId
        ? bars.filter((bar) => bar.employeeId === employeeId)
        : [],
    [bars, employeeId, view],
  );
  const selected = useMemo(() => {
    if (!employeeId) return [];
    if (day >= range.from && day <= range.to) {
      return bars.filter(
        (bar) => bar.employeeId === employeeId && bar.start <= day && bar.end >= day,
      );
    }
    // День мог остаться за пределами видимого интервала после сдвига периода.
    return tasksOn(ws, employeeId, day);
  }, [bars, day, employeeId, range.from, range.to, ws]);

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

      <div className="phone-planner-top">
        <p className="phone-selected" data-testid="phone-selected">
          {employeeId
            ? `${ws.employees.find((employee) => employee.id === employeeId)?.fullName ?? ''} · ${monthLabel(day)}`
            : 'Выберите сотрудника и дату'}
        </p>
        <button
          type="button"
          className="btn phone-today-button"
          data-testid="phone-day-today"
          title={fullDateLabel(snapshotDay)}
          onClick={onToday}
        >
          К дню снимка
        </button>
      </div>

      <div className="phone-period-nav">
        <button
          type="button"
          className="phone-period-button"
          aria-label="Предыдущий период"
          data-testid="phone-period-prev"
          onClick={() => onShiftPeriod(-1)}
        >
          ‹
        </button>
        <span className="phone-period-label" data-testid="phone-period-label">
          {periodLabel(view, anchor)}
        </span>
        <button
          type="button"
          className="phone-period-button"
          aria-label="Следующий период"
          data-testid="phone-period-next"
          onClick={() => onShiftPeriod(1)}
        >
          ›
        </button>
      </div>

      {view === 'employee' ? (
        <EmployeeCalendar
          anchor={anchor}
          day={day}
          bars={calendarBars}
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
          onPickDay={onPickDay}
          onEmployeeChange={onEmployeeChange}
        />
      )}

      <div className="phone-task-list" data-testid="phone-day-tasks">
        <h3>Задачи на {monthLabel(day)}</h3>
        {!employeeId ? (
          <p className="muted" data-testid="phone-day-tasks-invite">
            Выберите сотрудника и день, чтобы увидеть задачи
          </p>
        ) : selected.length === 0 ? (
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

/** The grid of two months: the whole team, the dates are signed on Mondays. */
function TwoMonthsGrid({
  days,
  rows,
  day,
  employeeId,
  onPickDay,
  onEmployeeChange,
}: {
  days: DateOnly[];
  rows: Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }>;
  day: DateOnly;
  employeeId: string | null;
  onPickDay: (employeeId: string, day: DateOnly) => void;
  onEmployeeChange: (employeeId: string) => void;
}) {
  const weeks = useMemo(() => weeksOf(days), [days]);
  const segments = useMemo(() => monthSegments(weeks), [weeks]);
  return (
    <div className="phone-months" data-testid="phone-months">
      <div className="phone-months-head phone-months-months-row">
        <span className="phone-months-corner" />
        <div className="phone-months-months">
          {segments.map((segment) => (
            <span
              key={segment.key}
              className="phone-month-segment"
              data-testid={`phone-month-segment-${segment.key}`}
              style={{ flexGrow: segment.weeks }}
            >
              {segment.label}
            </span>
          ))}
        </div>
      </div>
      <div className="phone-months-head phone-months-weekdays-row">
        <span className="phone-months-corner">Команда</span>
        <div className="phone-months-weeks" style={{ ['--phone-days' as string]: days.length }}>
          {weeks.map((week, index) => {
            const monday = week[0];
            if (!monday) return null;
            const full = fullDateLabel(monday);
            return (
              <span
                key={monday}
                className="phone-week-label"
                style={{ left: `${((index * 7 + 0.5) / Math.max(1, days.length)) * 100}%` }}
                data-testid={`phone-week-label-${monday}`}
                title={full}
                aria-label={full}
              >
                {Number(monday.slice(8))}
              </span>
            );
          })}
        </div>
      </div>
      {rows.map((row) => {
        const lanes = lanesOf(row.bars);
        return (
          <div key={row.employeeId} className="phone-months-row">
            <button
              type="button"
              className={`phone-employee${employeeId === row.employeeId ? ' is-active' : ''}`}
              data-testid={`phone-employee-${row.employeeId}`}
              onClick={() => onEmployeeChange(row.employeeId)}
            >
              {row.name}
            </button>
            <div className="phone-months-track" style={{ height: `${lanes * 16 + 2}px` }}>
              <div className="phone-months-days" style={{ ['--phone-days' as string]: days.length }}>
                {days.map((item) => (
                  <button
                    key={item}
                    type="button"
                    className={`phone-day${item === day ? ' is-selected' : ''}`}
                    data-testid={`phone-day-${row.employeeId}-${item}`}
                    onClick={() => onPickDay(row.employeeId, item)}
                    aria-label={item}
                  />
                ))}
              </div>
              {/* The narrow bars of the two months view do not catch the taps:
                  the colour stays on the grid and the full key is in the list
                  under the grid (R19). */}
              {row.bars.map((bar) => {
                const full = `${bar.jiraKey} · ${bar.title}`;
                return (
                  <span
                    key={`${bar.taskId}-${bar.start}`}
                    className="phone-bar phone-bar-compact"
                    role="img"
                    aria-label={full}
                    title={full}
                    style={{
                      left: `${positionOf(bar.start, days) * 100}%`,
                      width: `${widthOf(bar, days) * 100}%`,
                      top: `${bar.row * 16 + 1}px`,
                      background: row.color,
                    }}
                    data-testid={`phone-bar-${bar.jiraKey}`}
                  />
                );
              })}
            </div>
          </div>
        );
      })}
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
  return (
    <div className="phone-week" data-testid="phone-week">
      <div className="phone-week-head">
        <span className="phone-week-corner">Команда</span>
        <div className="phone-week-days">
          {days.map((item) => (
            <button
              key={item}
              type="button"
              className={`phone-week-day${item === day ? ' is-selected' : ''}`}
              data-testid={`phone-week-day-${item}`}
              onClick={() => onDayChange(item)}
            >
              <span>{weekdayOf(item)}</span>
              <span>{Number(item.slice(8))}</span>
            </button>
          ))}
        </div>
      </div>
      {employees.map((employee) => {
        const employeeBars = bars.filter((bar) => bar.employeeId === employee.id);
        const lanes = lanesOf(employeeBars);
        return (
          <div key={employee.id} className="phone-week-row" data-testid={`phone-week-row-${employee.id}`}>
            <div className="phone-week-name">
              {employee.fullName}
              <span className="muted">
                {' '}
                · {ws.roles.find((role) => role.id === employee.roleId)?.name ?? ''}
              </span>
            </div>
            <div className="phone-week-bars" style={{ height: `${lanes * 20 + 2}px` }}>
              {employeeBars.map((bar) => (
                <button
                  key={`${bar.taskId}-${bar.start}`}
                  type="button"
                  className="phone-week-bar"
                  style={{
                    left: `${positionOf(bar.start, days) * 100}%`,
                    width: `${widthOf(bar, days) * 100}%`,
                    top: `${bar.row * 20 + 1}px`,
                    background: employee.color,
                  }}
                  title={`${bar.jiraKey} · ${bar.title}`}
                  data-testid={`phone-week-bar-${bar.jiraKey}`}
                  onClick={() => onOpenTask(bar.taskId)}
                >
                  {bar.jiraKey}
                </button>
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

/** The calendar of one employee for two months: two separate months with weekdays. */
function EmployeeCalendar({
  anchor,
  day,
  bars,
  onDayChange,
}: {
  anchor: DateOnly;
  day: DateOnly;
  bars: PhoneBar[];
  onDayChange: (day: DateOnly) => void;
}) {
  const months = useMemo(() => monthsOf(anchor), [anchor]);
  return (
    <div className="phone-calendar" data-testid="phone-calendar">
      {months.map((monthStart) => {
        const key = monthStart.slice(0, 7);
        const cells = monthGrid(monthStart);
        return (
          <section
            key={key}
            className="phone-calendar-month"
            data-testid={`phone-calendar-month-${key}`}
          >
            <h4 className="phone-calendar-month-title" data-testid={`phone-calendar-title-${key}`}>
              {monthTitle(monthStart)}
            </h4>
            <div className="phone-calendar-weekdays" data-testid={`phone-calendar-weekdays-${key}`}>
              {WEEKDAYS.map((label) => (
                <span key={label}>{label}</span>
              ))}
            </div>
            <div className="phone-calendar-grid">
              {cells.map((item, index) => {
                if (!item) {
                  return <span key={`pad-${index}`} className="phone-calendar-pad" aria-hidden="true" />;
                }
                const count = bars.filter((bar) => bar.start <= item && bar.end >= item).length;
                return (
                  <button
                    key={item}
                    type="button"
                    className={`phone-calendar-day${item === day ? ' is-selected' : ''}${count > 0 ? ' has-work' : ''}`}
                    data-testid={`phone-calendar-day-${item}`}
                    onClick={() => onDayChange(item)}
                  >
                    {Number(item.slice(8))}
                    {count > 0 ? <span className="phone-calendar-count">{count}</span> : null}
                  </button>
                );
              })}
            </div>
          </section>
        );
      })}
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
