/**
 * The grid of the plan on the phone (T37).
 *
 * Three views of one grid: two months (the whole team), a week and the
 * calendar of one employee. The bars show the borders of the planned periods.
 * The narrow bars are not the only way to open a task: the list under the
 * grid opens the same task by its key.
 */
import { useMemo } from 'react';
import type { DateOnly, Workspace } from '../../domain/model';
import { effectiveCalendar } from '../../domain/calendar';
import { pack } from '../../features/planner/layout';

export type PhoneView = 'twoMonths' | 'week' | 'employee';

export interface PhoneBar {
  taskId: string;
  jiraKey: string;
  title: string;
  employeeId: string;
  employeeName: string;
  color: string;
  start: DateOnly;
  end: DateOnly;
  row: number;
}

/** The days of the range. */
export function daysOf(from: DateOnly, to: DateOnly): DateOnly[] {
  const days: DateOnly[] = [];
  const date = new Date(`${from}T00:00:00Z`);
  const end = new Date(`${to}T00:00:00Z`);
  while (date.getTime() <= end.getTime()) {
    days.push(date.toISOString().slice(0, 10));
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days;
}

/** The monday of the week of the day. */
export function mondayOf(day: DateOnly): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  const weekday = (date.getUTCDay() + 6) % 7;
  date.setUTCDate(date.getUTCDate() - weekday);
  return date.toISOString().slice(0, 10);
}

/** The bars of the plan of the range. */
export function barsOf(ws: Workspace, from: DateOnly, to: DateOnly): PhoneBar[] {
  const employees = new Map(ws.employees.map((employee) => [employee.id, employee]));
  const tasks = new Map(ws.tasks.map((task) => [task.id, task]));
  const byEmployee = new Map<string, PhoneBar[]>();
  for (const cycle of ws.cycles) {
    const employee = cycle.employeeId ? employees.get(cycle.employeeId) : undefined;
    const task = tasks.get(cycle.taskId);
    if (!employee || !task) continue;
    for (const period of cycle.periods) {
      if (period.end < from || period.start > to) continue;
      const bar: PhoneBar = {
        taskId: task.id,
        jiraKey: task.jiraKey ?? '—',
        title: task.title,
        employeeId: employee.id,
        employeeName: employee.fullName,
        color: employee.color,
        start: period.start,
        end: period.end,
        row: 0,
      };
      const list = byEmployee.get(employee.id) ?? [];
      list.push(bar);
      byEmployee.set(employee.id, list);
    }
  }
  const bars: PhoneBar[] = [];
  for (const list of byEmployee.values()) {
    const lanes = pack(
      list.map((bar) => ({
        id: `${bar.taskId}-${bar.start}`,
        periodId: `${bar.taskId}-${bar.start}`,
        start: bar.start,
        end: bar.end,
        workDays: 1,
        gapBefore: 0,
      })),
    );
    for (const bar of list) {
      const lane = lanes.find((item) => item.periodId === `${bar.taskId}-${bar.start}`);
      bars.push({ ...bar, row: lane?.row ?? 0 });
    }
  }
  return bars.sort((a, b) =>
    a.employeeName === b.employeeName
      ? a.start === b.start
        ? a.taskId.localeCompare(b.taskId)
        : a.start.localeCompare(b.start)
      : a.employeeName.localeCompare(b.employeeName),
  );
}

/** The tasks of the employee on the day. */
export function tasksOn(ws: Workspace, employeeId: string, day: DateOnly): PhoneBar[] {
  return barsOf(ws, day, day).filter((bar) => bar.employeeId === employeeId);
}

/** The rows of the team: the employees and their bars. */
export function rowsOf(ws: Workspace, bars: PhoneBar[]): Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }> {
  const rows: Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }> = [];
  for (const employee of ws.employees) {
    rows.push({
      employeeId: employee.id,
      name: employee.fullName,
      color: employee.color,
      bars: bars.filter((bar) => bar.employeeId === employee.id),
    });
  }
  return rows;
}

/** The capacity of the employee on the day in minutes. */
export function minutesOf(ws: Workspace, employeeId: string, day: DateOnly): number {
  const calendar = effectiveCalendar(ws);
  const minutes = calendar.weeklyMinutes[new Date(`${day}T00:00:00Z`).getUTCDay() === 0 ? 6 : new Date(`${day}T00:00:00Z`).getUTCDay() - 1] ?? 0;
  const absent = calendar.absences.some(
    (absence) => absence.employeeId === employeeId && absence.start <= day && absence.end >= day,
  );
  return absent ? 0 : minutes;
}

/** The label of the view for the screen. */
export const VIEW_LABELS: Record<PhoneView, string> = {
  twoMonths: '2 месяца',
  week: 'Неделя',
  employee: 'Сотрудник',
};

/** The range of the two months view around the day. */
export function twoMonthsRange(day: DateOnly): { from: DateOnly; to: DateOnly } {
  const date = new Date(`${day}T00:00:00Z`);
  const from = new Date(date.getTime());
  from.setUTCDate(1);
  from.setUTCMonth(from.getUTCMonth() - 1);
  const to = new Date(from.getTime());
  to.setUTCMonth(to.getUTCMonth() + 2);
  to.setUTCDate(0);
  return { from: from.toISOString().slice(0, 10), to: to.toISOString().slice(0, 10) };
}

/** The days of the two months view, grouped by the weeks. */
export function weeksOf(days: DateOnly[]): DateOnly[][] {
  const weeks: DateOnly[][] = [];
  for (const day of days) {
    const last = weeks[weeks.length - 1];
    if (!last || last.length === 7) weeks.push([]);
    weeks[weeks.length - 1].push(day);
  }
  return weeks;
}

/** The name of the weekday in the short form. */
export const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function weekdayOf(day: DateOnly): string {
  const index = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  return WEEKDAYS[index];
}

/** The month of the day for the header. */
export function monthLabel(day: DateOnly): string {
  const date = new Date(`${day}T00:00:00Z`);
  const months = [
    'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
  ];
  return `${date.getUTCDate()} ${months[date.getUTCMonth()]}`;
}

/** The bars of one employee for the calendar of the months. */
export function employeeBars(ws: Workspace, employeeId: string, from: DateOnly, to: DateOnly): PhoneBar[] {
  return barsOf(ws, from, to).filter((bar) => bar.employeeId === employeeId);
}

/** The selected bars of the day. */
export function useSelectedBars(
  ws: Workspace,
  employeeId: string | null,
  day: DateOnly,
): PhoneBar[] {
  return useMemo(() => {
    if (!employeeId) return [];
    return tasksOn(ws, employeeId, day);
  }, [day, employeeId, ws]);
}
