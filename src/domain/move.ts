/** Moving the whole current cycle and removing it from the calendar (C5.2, §8.1–8.2). */
import type { Cycle, DateOnly, WorkCalendar } from './model.ts';
import { sortPeriods } from './model.ts';
import { nextWorkday, shiftWorkday, workingDays } from './calendar.ts';
import { assertValidPeriods, materializePeriods, place } from './schedule.ts';

function requireEmployee(cycle: Cycle): string {
  if (!cycle.employeeId) throw new Error('План без исполнителя запрещён');
  return cycle.employeeId;
}

function countWorking(cal: WorkCalendar, employeeId: string, start: DateOnly, end: DateOnly): number {
  if (start > end) return 0;
  return workingDays(cal, employeeId, { start, end }).length;
}

/**
 * Move the whole current cycle by dropping the grabbed day onto targetDay
 * (and optionally another employee), C5.2. All periods, their working lengths
 * and working-day gaps are preserved; only the first period's position changes.
 * An unplanned cycle is placed from its duration/estimate for the target
 * employee, including a reopened cycle that has no assignee yet (§8.1).
 */
export function move(
  cycle: Cycle,
  grabbedDay: DateOnly,
  targetDay: DateOnly,
  targetEmployeeId: string | null,
  cal: WorkCalendar,
): Cycle {
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  const targetEmployee = targetEmployeeId ?? cycle.employeeId;
  if (!targetEmployee) throw new Error('План без исполнителя запрещён');
  const sorted = sortPeriods(cycle.periods);
  if (sorted.length === 0) {
    // Unplanned cycle: placing onto a day starts a single period from its duration
    return place(cycle, targetEmployee, targetDay, cal);
  }
  const sourceEmployee = requireEmployee(cycle);
  const grabbedPeriod = sorted.find((p) => p.start <= grabbedDay && p.end >= grabbedDay);
  if (!grabbedPeriod) throw new Error('Дата захвата вне периодов работы');
  const firstStart = sorted[0].start;
  // Working-day offset of the grabbed date from the very first period start,
  // counting every working day (including gaps between periods).
  const offset = countWorking(cal, sourceEmployee, firstStart, grabbedDay) - 1;
  if (offset < 0) throw new Error('Некорректная дата захвата');
  const normalizedTarget = nextWorkday(cal, targetEmployee, targetDay);
  const newFirstStart = shiftWorkday(cal, targetEmployee, normalizedTarget, -offset);
  const segments = sorted.map((p, i) => ({ workDays: p.workDays, gapBefore: i === 0 ? 0 : p.gapBefore }));
  const ids = sorted.map((p) => p.id);
  const periods = materializePeriods(cycle, segments, targetEmployee, newFirstStart, cal, ids);
  assertValidPeriods(periods);
  return { ...cycle, employeeId: targetEmployee, periods };
}

/** Remove the current plan and assignee, keeping status, estimate, baseline and history. */
export function unplan(cycle: Cycle): Cycle {
  if (cycle.closedOn) throw new Error('Нельзя менять закрытый цикл');
  return { ...cycle, employeeId: null, periods: [] };
}
