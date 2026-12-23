/** Capacity warnings and display helpers for planned load (T17, C5.4). */
import type { DateOnly, Filter, ID, WorkCalendar, Workspace } from './model.ts';
import { capacity, effectiveCalendar } from './calendar.ts';
import { allocate, collectAllocations, passesWorkFilter } from './allocation.ts';

/** Shown when a period has zero available capacity instead of dividing by zero. */
export const NO_AVAILABLE_TIME_TEXT = 'Нет доступного времени';

export function formatHours(minutes: number): string {
  const hours = Math.round((minutes / 60) * 100) / 100;
  return `${Number.isInteger(hours) ? hours : Number(hours.toFixed(1))} ч`;
}

export function percentText(percent: number | null): string {
  return percent === null ? NO_AVAILABLE_TIME_TEXT : `${percent}%`;
}

export interface CapacityWarning {
  code: 'OVERLOAD' | 'UNALLOCATED';
  employeeId: ID;
  /** Set for UNALLOCATED (the planned task that cannot be distributed). */
  taskId: ID | null;
  /** Set for OVERLOAD (the day above capacity). */
  day: DateOnly | null;
  minutes: number;
  message: string;
}

/**
 * Warnings for the planner and analytics (C5.4, mvp-decisions):
 * - OVERLOAD: allocated minutes on an employee-day exceed its capacity; the
 *   number is hours above capacity, since allocated minutes already include it;
 * - UNALLOCATED: a planned open task has no available day to distribute its
 *   estimate — reported without extending the plan.
 */
export function capacityWarnings(
  ws: Workspace,
  filter: Filter,
  cal: WorkCalendar = effectiveCalendar(ws),
): CapacityWarning[] {
  const warnings: CapacityWarning[] = [];

  const dayTotals = new Map<string, { employeeId: ID; day: DateOnly; minutes: number }>();
  for (const a of collectAllocations(ws, cal, filter)) {
    if (a.day < filter.from || a.day > filter.to) continue;
    const key = `${a.employeeId}|${a.day}`;
    const cell = dayTotals.get(key) ?? { employeeId: a.employeeId, day: a.day, minutes: 0 };
    cell.minutes += a.minutes;
    dayTotals.set(key, cell);
  }
  for (const cell of dayTotals.values()) {
    const cap = capacity(cal, cell.employeeId, cell.day);
    const over = cell.minutes - cap;
    if (over > 0) {
      warnings.push({
        code: 'OVERLOAD',
        employeeId: cell.employeeId,
        taskId: null,
        day: cell.day,
        minutes: over,
        message: `Перегрузка: ${formatHours(over)} сверх ёмкости`,
      });
    }
  }

  const taskById = new Map(ws.tasks.map((t) => [t.id, t]));
  for (const atomic of ws.atomics) {
    const task = taskById.get(atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const cycles = ws.cycles.filter((c) => c.taskId === task.id);
    const current =
      (atomic.latestCycleId ? cycles.find((c) => c.id === atomic.latestCycleId) : undefined) ??
      [...cycles].sort((a, b) => b.sequence - a.sequence)[0];
    // Only planned open cycles inside the period can leave minutes unallocated;
    // unplanned work lives in «Без плана» and closed cycles are frozen.
    if (!current || current.closedOn !== null || !current.employeeId || current.periods.length === 0) continue;
    if (
      !passesWorkFilter(ws, filter, {
        employeeId: current.employeeId,
        workTypeId: atomic.workTypeId,
        status: atomic.status,
      })
    ) {
      continue;
    }
    const overlaps = current.periods.some((p) => p.start <= filter.to && p.end >= filter.from);
    if (!overlaps) continue;
    const allocation = allocate(current, cal);
    if (allocation.unallocatedMin > 0) {
      warnings.push({
        code: 'UNALLOCATED',
        employeeId: current.employeeId,
        taskId: task.id,
        day: null,
        minutes: allocation.unallocatedMin,
        message: `Не распределено: ${formatHours(allocation.unallocatedMin)} — ${NO_AVAILABLE_TIME_TEXT}`,
      });
    }
  }

  return warnings;
}
