/** Working calendar, day exceptions and workday arithmetic (C5.1, T10). */
import type { DateOnly, DayKind, ID, Range, WorkCalendar } from './model.ts';
import { addDays, compareDays, eachDay, weekdayIndex } from './model.ts';

export type UnavailableSet = ReadonlySet<ID> | readonly ID[] | undefined;

function contains(set: UnavailableSet, id: ID): boolean {
  if (!set) return true; // with no directory info every absence blocks planning
  return Array.isArray(set) ? set.includes(id) : (set as ReadonlySet<ID>).has(id);
}

export function isAbsent(cal: WorkCalendar, employeeId: ID, day: DateOnly, unavailableTypes?: UnavailableSet): boolean {
  return cal.absences.some(
    (a) => a.employeeId === employeeId && a.start <= day && a.end >= day && contains(unavailableTypes, a.typeId),
  );
}

/** Resolve the day kind and minutes before absence: override > import > weekly mask. */
export function baseDay(cal: WorkCalendar, day: DateOnly): { kind: DayKind; minutes: number; label: string | null; source: 'override' | 'import' | 'weekday' } {
  const override = cal.overrides?.[day];
  if (override) {
    return { kind: override.kind, minutes: Math.max(0, override.minutes), label: override.label, source: 'override' };
  }
  const imported = cal.imports?.[day];
  if (imported) {
    return { kind: imported.kind, minutes: Math.max(0, imported.minutes), label: imported.label, source: 'import' };
  }
  const weekly = cal.weeklyMinutes[weekdayIndex(day)] ?? 0;
  return { kind: weekly > 0 ? 'workday' : 'weekend', minutes: Math.max(0, weekly), label: null, source: 'weekday' };
}

/** Standard minutes for the weekday (C5.1): weekly mask or 480 by default. */
function standardMinutes(cal: WorkCalendar, day: DateOnly): number {
  const weekly = cal.weeklyMinutes[weekdayIndex(day)] ?? 0;
  return weekly > 0 ? weekly : 480;
}

/** Minutes of a day before absence, honouring the shortened-day rule (standard − 60). */
function baseMinutes(cal: WorkCalendar, day: DateOnly): number {
  const base = baseDay(cal, day);
  if (base.kind === 'weekend' || base.kind === 'holiday') return 0;
  if (base.kind === 'short') {
    const byRule = Math.max(0, standardMinutes(cal, day) - 60);
    return base.minutes > 0 ? Math.min(base.minutes, byRule) : byRule;
  }
  return Math.max(0, base.minutes);
}

/** Capacity in minutes for an employee on a calendar day (C5.1). */
export function capacity(cal: WorkCalendar, employeeId: ID, day: DateOnly, unavailableTypes?: UnavailableSet): number {
  if (isAbsent(cal, employeeId, day, unavailableTypes)) return 0;
  return baseMinutes(cal, day);
}

export function dayCapacity(cal: WorkCalendar, day: DateOnly): number {
  return baseMinutes(cal, day);
}

export function validateCalendar(cal: WorkCalendar): string[] {
  const issues: string[] = [];
  if (!Array.isArray(cal.weeklyMinutes) || cal.weeklyMinutes.length !== 7) {
    issues.push('Рабочая неделя должна содержать 7 дней');
    return issues;
  }
  if (cal.weeklyMinutes.some((m) => !Number.isFinite(m) || m < 0)) issues.push('Отрицательная длительность рабочего дня');
  const hasWeekly = cal.weeklyMinutes.some((m) => m > 0);
  const hasException = [...Object.values(cal.imports ?? {}), ...Object.values(cal.overrides ?? {})].some(
    (d) => (d.kind === 'working_weekend' || d.kind === 'workday' || d.kind === 'short') && d.minutes > 0,
  );
  if (!hasWeekly && !hasException) issues.push('Весь календарь выключен: нет ни одного рабочего дня');
  return issues;
}

function assertCalendarHasWork(cal: WorkCalendar): void {
  const issues = validateCalendar(cal);
  if (issues.length > 0) throw new Error(issues[0]);
}

/**
 * Shift a date by a number of working days for an employee.
 * offset > 0 moves forward (next working days), offset < 0 moves backward.
 * Uses calendar arithmetic only, never millisecond division.
 */
export function shiftWorkday(cal: WorkCalendar, employeeId: ID, day: DateOnly, offset: number): DateOnly {
  assertCalendarHasWork(cal);
  if (!Number.isInteger(offset)) throw new Error('Сдвиг должен быть целым числом рабочих дней');
  if (offset === 0) return day;
  const step = offset > 0 ? 1 : -1;
  let remaining = Math.abs(offset);
  let cur = day;
  let guard = 0;
  const limit = 3700 * Math.max(1, Math.abs(offset));
  while (remaining > 0) {
    cur = addDays(cur, step);
    if (capacity(cal, employeeId, cur) > 0) remaining--;
    if (++guard > limit) throw new Error('Не удалось найти рабочие дни в календаре');
  }
  return cur;
}

/** Working days of an employee inside an inclusive range. */
export function workingDays(cal: WorkCalendar, employeeId: ID, range: Range, unavailableTypes?: UnavailableSet): DateOnly[] {
  if (range.start > range.end) return [];
  return eachDay(range.start, range.end).filter((d) => capacity(cal, employeeId, d, unavailableTypes) > 0);
}

/** Next available working day at or after `day`. */
export function nextWorkday(cal: WorkCalendar, employeeId: ID, day: DateOnly, unavailableTypes?: UnavailableSet): DateOnly {
  assertCalendarHasWork(cal);
  let cur = day;
  for (let i = 0; i < 3700; i++) {
    if (capacity(cal, employeeId, cur, unavailableTypes) > 0) return cur;
    cur = addDays(cur, 1);
  }
  throw new Error('Не удалось найти доступный рабочий день');
}

/** Previous available working day at or before `day`. */
export function prevWorkday(cal: WorkCalendar, employeeId: ID, day: DateOnly, unavailableTypes?: UnavailableSet): DateOnly {
  assertCalendarHasWork(cal);
  let cur = day;
  for (let i = 0; i < 3700; i++) {
    if (capacity(cal, employeeId, cur, unavailableTypes) > 0) return cur;
    cur = addDays(cur, -1);
  }
  throw new Error('Не удалось найти доступный рабочий день');
}

/** Count working days strictly between two dates (exclusive bounds) for an employee. */
export function workingDaysBetween(cal: WorkCalendar, employeeId: ID, after: DateOnly, before: DateOnly, unavailableTypes?: UnavailableSet): number {
  if (after >= before) return 0;
  const start = addDays(after, 1);
  const end = addDays(before, -1);
  if (start > end) return 0;
  return workingDays(cal, employeeId, { start, end }, unavailableTypes).length;
}

/** O(1) working-day arithmetic using the weekly mask; used for internal validation. */
/** Workspace calendar with only unavailable absence types blocking planning. */
export function effectiveCalendar(ws: { calendar: WorkCalendar; absenceTypes: Array<{ id: ID; unavailable: boolean }> }): WorkCalendar {
  const unavailable = new Set(ws.absenceTypes.filter((t) => t.unavailable).map((t) => t.id));
  return {
    ...ws.calendar,
    absences: (ws.calendar.absences ?? []).filter((a) => unavailable.has(a.typeId)),
  };
}

export function compareDates(a: DateOnly, b: DateOnly): number {
  return compareDays(a, b);
}
