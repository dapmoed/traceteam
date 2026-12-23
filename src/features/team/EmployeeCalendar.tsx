/** Individual calendar of an employee: planned work by day for the selected period (T26). */
import type { DateOnly, Workspace } from '../../domain/model';
import { eachDay } from '../../domain/model';
import { formatDisplayDate as formatRu } from '../../platform/displayDate';
import { capacity } from '../../domain/calendar';
import { effectiveCalendar } from '../../domain/calendar';

export interface EmployeeCalendarProps {
  ws: Workspace;
  employeeId: string;
  start: DateOnly;
  end: DateOnly;
  plannedByDay: Map<DateOnly, { minutes: number; tasks: string[] }>;
}

const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function EmployeeCalendar({
  ws,
  employeeId,
  start,
  end,
  plannedByDay,
}: EmployeeCalendarProps) {
  const cal = effectiveCalendar(ws);
  const days = eachDay(start, end);
  return (
    <div className="employee-calendar" data-testid="employee-calendar">
      {days.map((day) => {
        const planned = plannedByDay.get(day);
        const cap = capacity(cal, employeeId, day);
        const weekday = WEEKDAYS[(new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7];
        return (
          <div key={day} className="employee-day" data-testid={`employee-day-${day}`}>
            <span className="employee-day-title">
              {weekday} {formatRu(day)}
            </span>
            <span className="employee-day-hours">
              {planned && planned.minutes > 0 ? `${Math.round((planned.minutes / 60) * 10) / 10} ч` : cap > 0 ? `${cap / 60} ч` : '—'}
            </span>
            <span className="employee-day-tasks">
              {planned && planned.tasks.length > 0 ? planned.tasks.join(', ') : cap > 0 ? 'Свободно' : 'Недоступен'}
            </span>
          </div>
        );
      })}
    </div>
  );
}
