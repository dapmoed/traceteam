/** Plan allocation with overload and utilization (C5.4, T17). */
import type { Allocation, AtomicStatus, Cycle, DateOnly, Filter, FrozenDay, ID, WorkCalendar, Workspace } from './model.ts';
import { addDays, eachDay, sortPeriods } from './model.ts';
import { capacity, dayCapacity, effectiveCalendar } from './calendar.ts';

export interface AllocationResult {
  days: Allocation[];
  unallocatedMin: number;
}

/**
 * Sequentially spend the estimate over available days of all periods in order.
 * Overflow above capacity goes to the last available day as overflowMin.
 * estimateMin = null means the estimate equals the sum of available capacity
 * (estimatedByDuration = true). The cycle and its periods are never modified.
 */
export function allocate(cycle: Cycle, cal: WorkCalendar, standardDayMinutes = 480): AllocationResult {
  const employeeId = cycle.employeeId;
  // Capacity is read once per unique day of the periods: the calendar does not
  // change while the cycle is allocated, so the three passes of the allocation
  // share the same values instead of resolving the calendar again.
  const available: Array<{ day: DateOnly; cap: number }> = [];
  if (employeeId) {
    const seen = new Set<string>();
    for (const p of sortPeriods(cycle.periods)) {
      for (const day of eachDay(p.start, p.end)) {
        if (seen.has(day)) continue;
        seen.add(day);
        const cap = capacity(cal, employeeId, day);
        if (cap > 0) available.push({ day, cap });
      }
    }
    available.sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  }

  const totalCapacity = available.reduce((sum, item) => sum + item.cap, 0);

  if (available.length === 0 || !employeeId) {
    return { days: [], unallocatedMin: cycle.estimateMin ?? 0 };
  }

  const estimatedByDuration = cycle.estimateMin === null;
  const target = estimatedByDuration ? totalCapacity : Math.max(0, cycle.estimateMin as number);
  const days: Allocation[] = [];
  let remaining = target;

  available.forEach(({ day, cap }, index) => {
    const isLast = index === available.length - 1;
    if (estimatedByDuration) {
      days.push({
        day,
        minutes: cap,
        taskId: cycle.taskId,
        cycleId: cycle.id,
        employeeId,
        estimatedByDuration: true,
        overflowMin: 0,
      });
      return;
    }
    if (remaining === 0 && !isLast) {
      // Zero minutes after the estimate is exhausted, still part of duration
      days.push({
        day,
        minutes: 0,
        taskId: cycle.taskId,
        cycleId: cycle.id,
        employeeId,
        estimatedByDuration: false,
        overflowMin: 0,
      });
      return;
    }
    if (!isLast) {
      const take = Math.min(cap, remaining);
      remaining -= take;
      days.push({
        day,
        minutes: take,
        taskId: cycle.taskId,
        cycleId: cycle.id,
        employeeId,
        estimatedByDuration: false,
        overflowMin: 0,
      });
      return;
    }
    // Last available day receives normal share plus any leftover overflow
    const normal = Math.min(cap, remaining);
    remaining -= normal;
    const overflow = remaining;
    days.push({
      day,
      minutes: normal + overflow,
      taskId: cycle.taskId,
      cycleId: cycle.id,
      employeeId,
      estimatedByDuration: false,
      overflowMin: overflow,
    });
    remaining = 0;
  });

  void standardDayMinutes;
  return { days, unallocatedMin: 0 };
}

export interface Utilization {
  employeeId: ID;
  from: DateOnly;
  to: DateOnly;
  availableMin: number;
  allocatedMin: number;
  availableDays: number;
  plannedDays: number;
  minutesPercent: number | null;
  durationPercent: number | null;
  peak?: { day: DateOnly; minutes: number };
  overloadMin: number;
}

export interface WorkFilterSubject {
  employeeId: ID;
  workTypeId: ID | null;
  status: AtomicStatus;
}

/** Filters of C2 for load/analytics: employee/role/type/status against the actual work. */
export function passesWorkFilter(ws: Workspace, filter: Filter, subject: WorkFilterSubject): boolean {
  if (filter.employeeIds.length > 0 && !filter.employeeIds.includes(subject.employeeId)) return false;
  if (filter.workTypeIds.length > 0 && (!subject.workTypeId || !filter.workTypeIds.includes(subject.workTypeId))) {
    return false;
  }
  if (filter.statuses.length > 0 && !filter.statuses.includes(subject.status)) return false;
  if (filter.roleIds.length > 0) {
    const employee = ws.employees.find((e) => e.id === subject.employeeId);
    if (!employee || !filter.roleIds.includes(employee.roleId)) return false;
  }
  return true;
}

/**
 * Whether an allocation entry of an atomic task belongs to the report filter.
 * The status of the task is the status at the end of the period (C5.5).
 */
export function allocationMatches(
  ws: Workspace,
  atomic: { taskId: ID; workTypeId: ID | null; status: AtomicStatus },
  employeeId: ID,
  filter: Filter,
  statuses?: ReadonlyMap<ID, AtomicStatus>,
): boolean {
  return passesWorkFilter(ws, filter, {
    employeeId,
    workTypeId: atomic.workTypeId,
    status: statuses?.get(atomic.taskId) ?? atomic.status,
  });
}

/**
 * All planned minutes of the workspace as Allocation rows (C5.4):
 * - a closed cycle is counted once and only from its frozen_days;
 * - a current open cycle is allocated by `allocate`;
 * - cycles of tasks in the trash are excluded.
 * When `filter` is given, rows are matched against the actual assignee of the work.
 */
export function collectAllocations(
  ws: Workspace,
  cal: WorkCalendar = effectiveCalendar(ws),
  filter?: Filter,
  statuses?: ReadonlyMap<ID, AtomicStatus>,
): Allocation[] {
  const out: Allocation[] = [];
  const taskById = new Map(ws.tasks.map((t) => [t.id, t]));
  // Cycles and frozen days are indexed once instead of filtering the full
  // workspace for every atomic task and every closed cycle.
  const cyclesByTask = new Map<ID, Cycle[]>();
  for (const cycle of ws.cycles) {
    const list = cyclesByTask.get(cycle.taskId);
    if (list) list.push(cycle);
    else cyclesByTask.set(cycle.taskId, [cycle]);
  }
  const frozenByCycle = new Map<ID, FrozenDay[]>();
  for (const frozen of ws.frozenDays) {
    const list = frozenByCycle.get(frozen.cycleId);
    if (list) list.push(frozen);
    else frozenByCycle.set(frozen.cycleId, [frozen]);
  }
  const processedCycles = new Set<string>();
  for (const atomic of ws.atomics) {
    const task = taskById.get(atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const cycles = cyclesByTask.get(task.id) ?? [];
    for (const cycle of cycles) {
      if (processedCycles.has(cycle.id)) continue;
      processedCycles.add(cycle.id);
      const frozen = frozenByCycle.get(cycle.id) ?? [];
      const entries: Allocation[] =
        cycle.closedOn !== null
          ? frozen.map((f) => ({
                day: f.day,
                minutes: f.minutes,
                taskId: task.id,
                cycleId: cycle.id,
                employeeId: f.employeeId,
                estimatedByDuration: f.estimatedByDuration,
                overflowMin: f.overflowMin,
              }))
          : allocate(cycle, cal).days;
      for (const entry of entries) {
        if (
          filter &&
          !passesWorkFilter(ws, filter, {
            employeeId: entry.employeeId,
            workTypeId: atomic.workTypeId,
            status: statuses?.get(task.id) ?? atomic.status,
          })
        ) {
          continue;
        }
        out.push(entry);
      }
    }
  }
  return out;
}

/**
 * Capacity of the days of a period, indexed once for the whole team:
 * the calendar is resolved per day instead of per employee and per day,
 * and absence ranges become a set of blocked day indexes of the employee.
 */
export interface CalendarDayIndex {
  days: DateOnly[];
  /** Team capacity before absences, aligned with `days`. */
  base: number[];
  /** Day indexes blocked by an absence of the employee. */
  absentByEmployee: Map<ID, Set<number>>;
}

export function indexCalendarDays(cal: WorkCalendar, from: DateOnly, to: DateOnly): CalendarDayIndex {
  const days = eachDay(from, to);
  const base = days.map((day) => dayCapacity(cal, day));
  const indexByDay = new Map(days.map((day, index) => [day, index]));
  const absentByEmployee = new Map<ID, Set<number>>();
  for (const absence of cal.absences ?? []) {
    const start = absence.start < from ? from : absence.start;
    const end = absence.end > to ? to : absence.end;
    if (start > end) continue;
    let set = absentByEmployee.get(absence.employeeId);
    if (!set) {
      set = new Set<number>();
      absentByEmployee.set(absence.employeeId, set);
    }
    for (const day of eachDay(start, end)) {
      const index = indexByDay.get(day);
      if (index !== undefined) set.add(index);
    }
  }
  return { days, base, absentByEmployee };
}

/**
 * Utilization per employee for a filter period. Closed cycles contribute their
 * frozen allocation exactly once; open cycles are allocated. Minutes are summed
 * without capping at 100%, overload is reported separately. Employee filter
 * counts only the selected assignee's work. `allocations` may carry the full
 * (unfiltered) allocation rows of the same workspace and calendar; they are
 * matched against the filter here instead of running the allocation again.
 */
export function utilization(
  ws: Workspace,
  filter: Filter,
  cal: WorkCalendar = effectiveCalendar(ws),
  statuses?: ReadonlyMap<ID, AtomicStatus>,
  allocations?: Allocation[],
  dayIndex?: CalendarDayIndex,
): Utilization[] {
  const employees = ws.employees.filter(
    (e) =>
      !e.archivedAt &&
      (filter.employeeIds.length === 0 || filter.employeeIds.includes(e.id)) &&
      (filter.roleIds.length === 0 || filter.roleIds.includes(e.roleId)),
  );

  const atomicById = allocations ? new Map(ws.atomics.map((a) => [a.taskId, a])) : null;
  const rows = allocations ?? collectAllocations(ws, cal, filter, statuses);
  const byEmployee = new Map<string, Map<DateOnly, { minutes: number; plannedTasks: number }>>();
  for (const a of rows) {
    if (allocations && atomicById) {
      const atomic = atomicById.get(a.taskId);
      if (!atomic) continue;
      if (
        !passesWorkFilter(ws, filter, {
          employeeId: a.employeeId,
          workTypeId: atomic.workTypeId,
          status: statuses?.get(a.taskId) ?? atomic.status,
        })
      ) {
        continue;
      }
    }
    if (a.day < filter.from || a.day > filter.to) continue;
    let map = byEmployee.get(a.employeeId);
    if (!map) {
      map = new Map();
      byEmployee.set(a.employeeId, map);
    }
    const cell = map.get(a.day) ?? { minutes: 0, plannedTasks: 0 };
    cell.minutes += a.minutes;
    cell.plannedTasks += 1;
    map.set(a.day, cell);
  }

  const index = dayIndex ?? indexCalendarDays(cal, filter.from, filter.to);
  const result: Utilization[] = [];
  for (const emp of employees) {
    const map = byEmployee.get(emp.id) ?? new Map();
    const absent = index.absentByEmployee.get(emp.id);
    let availableMin = 0;
    let availableDays = 0;
    let allocatedMin = 0;
    let plannedDays = 0;
    let overloadMin = 0;
    let peak: { day: DateOnly; minutes: number } | undefined;
    for (let position = 0; position < index.days.length; position += 1) {
      const day = index.days[position];
      const cap = absent?.has(position) ? 0 : index.base[position];
      if (cap > 0) {
        availableMin += cap;
        availableDays += 1;
      }
      const cell = map.get(day);
      if (cell) {
        allocatedMin += cell.minutes;
        plannedDays += cell.plannedTasks;
        overloadMin += Math.max(0, cell.minutes - cap);
        if (!peak || cell.minutes > peak.minutes) peak = { day, minutes: cell.minutes };
      }
    }
    result.push({
      employeeId: emp.id,
      from: filter.from,
      to: filter.to,
      availableMin,
      allocatedMin,
      availableDays,
      plannedDays,
      minutesPercent: availableMin > 0 ? Math.round((allocatedMin / availableMin) * 100) : null,
      durationPercent: availableDays > 0 ? Math.round((plannedDays / availableDays) * 100) : null,
      peak: peak && peak.minutes > 0 ? peak : undefined,
      overloadMin,
    });
  }
  return result;
}

export function minutesByDay(days: Allocation[], from: DateOnly, to: DateOnly): number[] {
  const map = new Map(days.map((d) => [d.day, d.minutes]));
  return eachDay(from, to).map((d) => map.get(d) ?? 0);
}

export function addDaysUtil(day: DateOnly, n: number): DateOnly {
  return addDays(day, n);
}
