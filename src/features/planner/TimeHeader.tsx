import type { DateOnly, WorkCalendar } from '../../domain/model';
import { baseDay, isAbsent, type UnavailableSet } from '../../domain/calendar';
import { monthsInRange, type MonthSpan } from './layout';

export interface TimeHeaderProps {
  days: DateOnly[];
  months: MonthSpan[];
  dayWidth: number;
  today: DateOnly;
  calendar: WorkCalendar;
  nameWidth: number;
  employeeCount: number;
}

export function dayClass(cal: WorkCalendar, day: DateOnly, today: DateOnly, employeeId?: string, unavailable?: UnavailableSet): string {
  const base = baseDay(cal, day);
  const classes: string[] = ['day-col'];
  if (base.kind === 'holiday') classes.push('day-holiday');
  else if (base.kind === 'weekend') classes.push('day-weekend');
  if (employeeId && isAbsent(cal, employeeId, day, unavailable)) classes.push('day-absence');
  if (day === today) classes.push('day-today');
  return classes.join(' ');
}

export function TimeHeader({ days, months, dayWidth, today, calendar, nameWidth, employeeCount }: TimeHeaderProps) {
  return (
    <div className="time-header" data-testid="time-header">
      <div className="month-row">
        <div className="name-head corner" style={{ width: nameWidth }}>
          <span>Сотрудники</span>
          <span className="count-badge">{employeeCount}</span>
        </div>
        <div className="months" style={{ width: days.length * dayWidth }}>
          {months.map((m) => (
            <div
              key={`${m.year}-${m.month}`}
              className="month-cell"
              style={{ width: m.days.length * dayWidth, left: m.startIndex * dayWidth }}
              data-testid="month-header"
            >
              {m.label}
            </div>
          ))}
        </div>
      </div>
      <div className="date-row">
        <div className="name-head corner date-corner" style={{ width: nameWidth }} />
        <div className="dates" style={{ width: days.length * dayWidth }}>
          {days.map((day) => {
            const base = baseDay(calendar, day);
            const cls = dayClass(calendar, day, today);
            const num = Number(day.slice(8, 10));
            return (
              <div
                key={day}
                className={`date-cell ${cls.replace('day-col', '')}`}
                style={{ width: dayWidth }}
                data-day={day}
                data-kind={base.kind}
                data-testid="day-column"
                title={base.label ?? undefined}
              >
                {num}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

export { monthsInRange };
