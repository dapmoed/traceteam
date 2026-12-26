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
  /** The real identifier of the period, with the cycle of the task (F21). */
  periodId: string;
  /** The cycle of the task the period belongs to (F21). */
  cycleId: string;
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

/** Monday = 0 … Sunday = 6. */
export function weekdayIndex(day: DateOnly): number {
  return (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
}

/** The date shifted by the number of calendar days. */
export function shiftDays(day: DateOnly, offset: number): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

/** Shifts the day by whole months, clamping the day to the length of the month. */
export function shiftMonths(day: DateOnly, months: number): DateOnly {
  const date = new Date(`${day}T00:00:00Z`);
  const dateOfMonth = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month, Math.min(dateOfMonth, last))).toISOString().slice(0, 10);
}

/** The monday of the week of the day. */
export function mondayOf(day: DateOnly): DateOnly {
  return shiftDays(day, -weekdayIndex(day));
}

/**
 * The row of every bar of one employee: the lanes are indexed by the real
 * identifier of the period, so the search per bar is not repeated (F21).
 */
function rowsOfLanes(list: PhoneBar[]): Map<string, number> {
  const lanes = pack(
    list.map((bar) => ({
      id: bar.periodId,
      start: bar.start,
      end: bar.end,
      workDays: 1,
      gapBefore: 0,
      taskId: bar.taskId,
    })),
  );
  const rowOf = new Map<string, number>();
  for (const lane of lanes) rowOf.set(lane.periodId, lane.row);
  return rowOf;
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
        periodId: period.id,
        cycleId: cycle.id,
      };
      const list = byEmployee.get(employee.id) ?? [];
      list.push(bar);
      byEmployee.set(employee.id, list);
    }
  }
  const bars: PhoneBar[] = [];
  for (const list of byEmployee.values()) {
    const rowOf = rowsOfLanes(list);
    for (const bar of list) {
      bars.push({ ...bar, row: rowOf.get(bar.periodId) ?? 0 });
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

/**
 * The tasks of the employee on the day. Only the periods of that employee are
 * built: the schedule of the whole team is not walked again for one day
 * (F21).
 */
export function tasksOn(ws: Workspace, employeeId: string, day: DateOnly): PhoneBar[] {
  const employee = ws.employees.find((item) => item.id === employeeId);
  if (!employee) return [];
  const tasks = new Map(ws.tasks.map((task) => [task.id, task]));
  const list: PhoneBar[] = [];
  for (const cycle of ws.cycles) {
    if (cycle.employeeId !== employeeId) continue;
    const task = tasks.get(cycle.taskId);
    if (!task) continue;
    for (const period of cycle.periods) {
      if (period.end < day || period.start > day) continue;
      list.push({
        taskId: task.id,
        jiraKey: task.jiraKey ?? '—',
        title: task.title,
        employeeId: employee.id,
        employeeName: employee.fullName,
        color: employee.color,
        start: period.start,
        end: period.end,
        row: 0,
        periodId: period.id,
        cycleId: cycle.id,
      });
    }
  }
  const rowOf = rowsOfLanes(list);
  return list
    .map((bar) => ({ ...bar, row: rowOf.get(bar.periodId) ?? 0 }))
    .sort((a, b) =>
      a.start === b.start ? a.taskId.localeCompare(b.taskId) : a.start.localeCompare(b.start),
    );
}

/** The bars of every employee: the grouping is made in one pass (F21). */
export function groupByEmployee(bars: PhoneBar[]): Map<string, PhoneBar[]> {
  const grouped = new Map<string, PhoneBar[]>();
  for (const bar of bars) {
    const list = grouped.get(bar.employeeId) ?? [];
    list.push(bar);
    grouped.set(bar.employeeId, list);
  }
  return grouped;
}

/** The rows of the team: the employees and their bars. */
export function rowsOf(ws: Workspace, bars: PhoneBar[]): Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }> {
  const grouped = groupByEmployee(bars);
  const rows: Array<{ employeeId: string; name: string; color: string; bars: PhoneBar[] }> = [];
  for (const employee of ws.employees) {
    rows.push({
      employeeId: employee.id,
      name: employee.fullName,
      color: employee.color,
      bars: grouped.get(employee.id) ?? [],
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

const MONTHS_GEN = [
  'января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
  'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря',
];

const MONTHS_NOM = [
  'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь',
  'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь',
];

/** The first day of the month of the day. */
export function monthStartOf(day: DateOnly): DateOnly {
  return `${day.slice(0, 7)}-01`;
}

/** The last day of the month of the day. */
export function monthEndOf(day: DateOnly): DateOnly {
  const [year, month] = day.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
}

/** The two months of the view around the anchor: the previous one and the anchor's one. */
export function monthsOf(anchor: DateOnly): [DateOnly, DateOnly] {
  const current = monthStartOf(anchor);
  return [shiftMonths(current, -1), current];
}

/**
 * The range of the two months view around the anchor: whole Monday-to-Sunday
 * weeks that cover the previous and the anchor month (R18). The first week
 * starts on the first Monday inside the first month, so the week labels are
 * always Mondays and match the day columns.
 */
export function twoMonthsRange(anchor: DateOnly): { from: DateOnly; to: DateOnly } {
  const [firstMonth, secondMonth] = monthsOf(anchor);
  const from = shiftDays(firstMonth, (7 - weekdayIndex(firstMonth)) % 7);
  const last = monthEndOf(secondMonth);
  const to = shiftDays(last, 6 - weekdayIndex(last));
  return { from, to };
}

/** The actual boundaries of the months named in the header of the two months view. */
export function headerMonthsRange(anchor: DateOnly): { from: DateOnly; to: DateOnly } {
  const [first, second] = monthsOf(anchor);
  return { from: first, to: monthEndOf(second) };
}

/**
 * The day belongs to a neighbouring month: the two months view is aligned by
 * the weeks, so it shows the tail of the previous month and the head of the
 * next one (F12).
 */
export function isOutsideHeader(day: DateOnly, bounds: { from: DateOnly; to: DateOnly }): boolean {
  return day < bounds.from || day > bounds.to;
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

/** The cells of one month calendar: leading and trailing empty cells complete the weeks. */
export function monthGrid(monthDay: DateOnly): Array<DateOnly | null> {
  const first = monthStartOf(monthDay);
  const last = monthEndOf(first);
  const cells: Array<DateOnly | null> = [];
  for (let index = 0; index < weekdayIndex(first); index += 1) cells.push(null);
  for (const day of daysOf(first, last)) cells.push(day);
  while (cells.length % 7 !== 0) cells.push(null);
  return cells;
}

/** The name of the weekday in the short form. */
export const WEEKDAYS = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'];

export function weekdayOf(day: DateOnly): string {
  return WEEKDAYS[weekdayIndex(day)];
}

/** The month of the day for the header. */
export function monthLabel(day: DateOnly): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTHS_GEN[date.getUTCMonth()]}`;
}

/** The full date for the accessible label of a week: "2 ноября 2026". */
export function fullDateLabel(day: DateOnly): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${date.getUTCDate()} ${MONTHS_GEN[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The name of the month with the year: "Ноябрь 2026". */
export function monthTitle(day: DateOnly): string {
  const date = new Date(`${day}T00:00:00Z`);
  return `${MONTHS_NOM[date.getUTCMonth()]} ${date.getUTCFullYear()}`;
}

/** The period of the view for the header and its arrows (R16). */
export function periodLabel(view: PhoneView, anchor: DateOnly): string {
  if (view === 'week') {
    const from = mondayOf(anchor);
    const to = shiftDays(from, 6);
    const [fromYear, fromMonth, fromDay] = from.split('-').map(Number);
    const [toYear, toMonth, toDay] = to.split('-').map(Number);
    if (fromYear === toYear && fromMonth === toMonth) {
      return `${fromDay}–${toDay} ${MONTHS_GEN[toMonth - 1]} ${toYear}`;
    }
    if (fromYear === toYear) {
      return `${fromDay} ${MONTHS_GEN[fromMonth - 1]} – ${toDay} ${MONTHS_GEN[toMonth - 1]} ${toYear}`;
    }
    return `${fromDay} ${MONTHS_GEN[fromMonth - 1]} ${fromYear} – ${toDay} ${MONTHS_GEN[toMonth - 1]} ${toYear}`;
  }
  const [first, second] = monthsOf(anchor);
  const [firstYear, firstMonth] = first.split('-').map(Number);
  const [secondYear, secondMonth] = second.split('-').map(Number);
  const firstName = MONTHS_NOM[firstMonth - 1];
  const secondName = MONTHS_NOM[secondMonth - 1].toLowerCase();
  return firstYear === secondYear
    ? `${firstName} — ${secondName} ${secondYear}`
    : `${firstName} ${firstYear} — ${secondName} ${secondYear}`;
}

/** The anchor of the visible interval moved one step of the view forward or back. */
export function stepAnchor(view: PhoneView, anchor: DateOnly, direction: -1 | 1): DateOnly {
  return view === 'week' ? shiftDays(anchor, direction * 7) : shiftMonths(anchor, direction);
}

/** The number of lanes of the bars of one row. */
export function lanesOf(bars: PhoneBar[]): number {
  let lanes = 1;
  for (const bar of bars) {
    if (bar.row + 1 > lanes) lanes = bar.row + 1;
  }
  return lanes;
}

/** The month segments of the week-aligned two months view. */
export function monthSegments(weeks: DateOnly[][]): Array<{ key: string; label: string; weeks: number }> {
  const segments: Array<{ key: string; label: string; weeks: number }> = [];
  for (const week of weeks) {
    const monday = week[0];
    if (!monday) continue;
    const key = monday.slice(0, 7);
    const last = segments[segments.length - 1];
    if (last && last.key === key) {
      last.weeks += 1;
    } else {
      segments.push({ key, label: monthTitle(monday), weeks: 1 });
    }
  }
  return segments;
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
