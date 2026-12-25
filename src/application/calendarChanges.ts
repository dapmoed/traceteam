/** Availability changes and the replan of the affected work (T25, §6). */
import type { Cycle, DateOnly, ID, ImportedDay, Period, Workspace } from '../domain/model';
import { addDays, eachDay, sortPeriods } from '../domain/model';
import { capacity, effectiveCalendar, nextWorkday } from '../domain/calendar';
import { assertValidPeriods, materializePeriods } from '../domain/schedule';

export interface AvailabilityChange {
  employeeId: ID;
  typeId: ID;
  start: DateOnly;
  end: DateOnly;
  comment?: string | null;
}

export interface ReplanConflict {
  taskId: ID;
  taskTitle: string;
  employeeId: ID;
  employeeName: string;
  /** The first day of the work that became unavailable. */
  day: DateOnly;
  /** The proposed new day, null when no working day is available. */
  suggestedDay: DateOnly | null;
  /** The conflict can be resolved by moving the work. */
  resolvable: boolean;
  message: string;
}

export interface ReplanPlan {
  moves: Array<{ taskId: ID; employeeId: ID; grabbedDay: DateOnly; to: DateOnly; targetDay: DateOnly }>;
  conflicts: ReplanConflict[];
}

/** Calendar with the planned absences applied. */
export function calendarWithAbsences(ws: Workspace, changes: AvailabilityChange[]): Workspace['calendar'] {
  const unavailable = new Set(ws.absenceTypes.filter((t) => t.unavailable).map((t) => t.id));
  const additions = changes
    .filter((c) => unavailable.has(c.typeId))
    .map((c) => ({
      id: `absence-${c.employeeId}-${c.typeId}-${c.start}`,
      employeeId: c.employeeId,
      typeId: c.typeId,
      start: c.start,
      end: c.end,
      comment: c.comment ?? null,
    }));
  const absences = [...(ws.calendar.absences ?? []), ...additions];
  return { ...ws.calendar, absences };
}

function currentCycle(ws: Workspace, taskId: ID): Cycle | null {
  const atomic = ws.atomics.find((a) => a.taskId === taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const found = ws.cycles.find((c) => c.id === atomic.latestCycleId);
    if (found) return found;
  }
  return ws.cycles.filter((c) => c.taskId === taskId).sort((a, b) => b.sequence - a.sequence)[0] ?? null;
}

/** Days of the cycle that fall into the changed period. */
function affectedDays(cycle: Cycle, start: DateOnly, end: DateOnly): DateOnly[] {
  const days: DateOnly[] = [];
  for (const period of cycle.periods) {
    if (period.start > end || period.end < start) continue;
    for (const day of eachDay(period.start, period.end)) {
      if (day >= start && day <= end) days.push(day);
    }
  }
  return days.sort();
}

/**
 * Shift the work of a cycle that starts after the changed period.
 * The working length and the working gaps stay the same, the periods before the
 * changed range keep their place.
 */
export function shiftAfterAbsence(
  cycle: Cycle,
  employeeId: ID,
  from: DateOnly,
  to: DateOnly,
  cal: Workspace['calendar'],
): Cycle {
  const sorted = sortPeriods(cycle.periods);
  const index = sorted.findIndex((p) => p.start <= to && p.end >= from);
  if (index < 0) throw new Error('Дата вне периодов работы');
  const head = sorted.slice(0, index);
  const tail = sorted.slice(index);
  const segments = tail.map((p) => ({ workDays: p.workDays, gapBefore: p.gapBefore }));
  const ids = tail.map((p) => p.id);
  const movedTail = materializePeriods(cycle, segments, employeeId, addDays(to, 1), cal, ids);
  if (movedTail.length > 0) movedTail[0] = { ...movedTail[0], gapBefore: tail[0].gapBefore };
  const periods = [...head, ...movedTail];
  assertValidPeriods(periods);
  return { ...cycle, employeeId, periods };
}

/**
 * Preview of the replan after the availability changes: the work of the affected
 * employee is proposed to move to the next working day, the rest stays with a warning.
 */
export function previewReplan(ws: Workspace, changes: AvailabilityChange[]): ReplanPlan {
  const cal = calendarWithAbsences(ws, changes);
  const moves: ReplanPlan['moves'] = [];
  const conflicts: ReplanConflict[] = [];
  const seen = new Set<ID>();

  for (const change of changes) {
    const employee = ws.employees.find((e) => e.id === change.employeeId);
    if (!employee) continue;
    const cycles = ws.cycles.filter(
      (c) => c.taskId && c.employeeId === change.employeeId && !c.closedOn && c.periods.length > 0,
    );
    for (const cycle of cycles) {
      if (seen.has(cycle.id)) continue;
      const days = affectedDays(cycle, change.start, change.end);
      if (days.length === 0) continue;
      seen.add(cycle.id);
      const task = ws.tasks.find((t) => t.id === cycle.taskId);
      const grabbedDay = days[0];
      let suggestedDay: DateOnly | null = null;
      let message: string;
      try {
        suggestedDay = nextWorkday(cal, change.employeeId, addDays(change.end, 1));
        // The move must keep the work outside the changed period.
        const moved = shiftAfterAbsence(cycle, change.employeeId, grabbedDay, change.end, cal);
        const stillBlocked = moved.periods.some((p) => p.start <= change.end && p.end >= change.start);
        if (stillBlocked) {
          message = `Работа «${task?.title ?? cycle.taskId}» частично остаётся в отпуске`;
          conflicts.push({
            taskId: cycle.taskId,
            taskTitle: task?.title ?? cycle.taskId,
            employeeId: change.employeeId,
            employeeName: employee.fullName,
            day: grabbedDay,
            suggestedDay,
            resolvable: false,
            message,
          });
          continue;
        }
        moves.push({
          taskId: cycle.taskId,
          employeeId: change.employeeId,
          grabbedDay,
          to: change.end,
          targetDay: suggestedDay,
        });
        message = `Работа «${task?.title ?? cycle.taskId}» переносится на ${suggestedDay}`;
      } catch {
        message = `Нет рабочего дня для переноса работы «${task?.title ?? cycle.taskId}»`;
      }
      conflicts.push({
        taskId: cycle.taskId,
        taskTitle: task?.title ?? cycle.taskId,
        employeeId: change.employeeId,
        employeeName: employee.fullName,
        day: grabbedDay,
        suggestedDay,
        resolvable: suggestedDay !== null,
        message,
      });
    }
  }
  return { moves, conflicts };
}

export interface CalendarImportConflict extends ReplanConflict {
  /** Period bounds before the calendar change. */
  beforePeriods: Period[];
  /** Recalculated bounds; null when the work cannot be moved. */
  afterPeriods: Period[] | null;
}

export interface CalendarImportPlan {
  calendar: Workspace['calendar'];
  conflicts: CalendarImportConflict[];
  moves: ReplanPlan['moves'];
}

/** Calendar with the import layer of one year replaced by the new days. */
export function calendarWithImportDays(
  ws: Workspace,
  year: number,
  days: ImportedDay[],
  source = 'xmlcalendar.ru',
): Workspace['calendar'] {
  const imports: Record<string, ImportedDay> = {};
  for (const [day, value] of Object.entries(ws.calendar.imports ?? {})) {
    if (value.year === year || day.startsWith(`${year}-`)) continue;
    imports[day] = value;
  }
  for (const day of days) {
    if (day.day.slice(0, 4) !== String(year)) continue;
    imports[day.day] = { ...day, year, source: day.source || source };
  }
  return { ...ws.calendar, imports };
}

/**
 * Preview of the calendar change: open works that lose a working day are shown
 * with the previous and recalculated bounds. Only the selected works are moved
 * by the import command (C5).
 */
export function previewCalendarImport(
  ws: Workspace,
  year: number,
  days: ImportedDay[],
  source = 'xmlcalendar.ru',
): CalendarImportPlan {
  const calendar = calendarWithImportDays(ws, year, days, source);
  const oldCal = effectiveCalendar(ws);
  const newCal = effectiveCalendar({ ...ws, calendar });
  const conflicts: CalendarImportConflict[] = [];
  const moves: ReplanPlan['moves'] = [];

  for (const atomic of ws.atomics) {
    if (atomic.status === 'closed') continue;
    const task = ws.tasks.find((t) => t.id === atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const cycle = currentCycle(ws, atomic.taskId);
    if (!cycle || cycle.closedOn || !cycle.employeeId || cycle.periods.length === 0) continue;
    if (ws.cycles.some((c) => c.taskId === atomic.taskId && c.sequence > cycle.sequence)) continue;
    const employeeId = cycle.employeeId;
    const employee = ws.employees.find((e) => e.id === employeeId);
    const affected: DateOnly[] = [];
    for (const period of cycle.periods) {
      for (const day of eachDay(period.start, period.end)) {
        if (capacity(oldCal, employeeId, day) > 0 && capacity(newCal, employeeId, day) === 0) {
          affected.push(day);
        }
      }
    }
    if (affected.length === 0) continue;
    affected.sort();
    const grabbedDay = affected[0];
    const to = affected[affected.length - 1];
    const beforePeriods = cycle.periods.map((p) => ({ ...p }));
    try {
      const suggestedDay = nextWorkday(newCal, employeeId, addDays(to, 1));
      const shifted = shiftAfterAbsence(cycle, employeeId, grabbedDay, to, newCal);
      moves.push({ taskId: task.id, employeeId, grabbedDay, to, targetDay: suggestedDay });
      conflicts.push({
        taskId: task.id,
        taskTitle: task.title,
        employeeId,
        employeeName: employee?.fullName ?? employeeId,
        day: grabbedDay,
        suggestedDay,
        resolvable: true,
        message: `Работа «${task.title}» переносится на ${suggestedDay}`,
        beforePeriods,
        afterPeriods: shifted.periods.map((p) => ({ ...p })),
      });
    } catch {
      conflicts.push({
        taskId: task.id,
        taskTitle: task.title,
        employeeId,
        employeeName: employee?.fullName ?? employeeId,
        day: grabbedDay,
        suggestedDay: null,
        resolvable: false,
        message: `Нет рабочего дня для переноса работы «${task.title}»`,
        beforePeriods,
        afterPeriods: null,
      });
    }
  }
  return { calendar, conflicts, moves };
}

/** Cycles of the employee that have no plan at all (nothing to move). */
export function unplannedTasksOf(ws: Workspace, employeeId: ID): string[] {
  return ws.atomics
    .filter((a) => {
      const cycle = currentCycle(ws, a.taskId);
      return cycle?.employeeId === employeeId && cycle.periods.length === 0 && !a.status.includes('closed');
    })
    .map((a) => a.taskId);
}
