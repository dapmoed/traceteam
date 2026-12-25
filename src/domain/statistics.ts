/**
 * Calculations of the analytics (T29).
 *
 * Two independent rows: the upper level (composite parents and standalone
 * atomic tasks) and the atomic level (standalone tasks and subtasks). The
 * overall total of the two rows is never calculated. Every atomic task is
 * counted once, a parent never doubles the hours of its children
 * (docs/design/analytics.md, §8.4, C5.5).
 */
import type { AtomicStatus, DateOnly, ID, Period, Task, TaskEvent, Workspace } from './model.ts';
import { eachDay, sortPeriods } from './model.ts';
import {
  allocationMatches,
  collectAllocations,
  indexCalendarDays,
  utilization,
  type CalendarDayIndex,
} from './allocation.ts';
import { effectiveCalendar } from './calendar.ts';
import { statusesAt, taskExistsAt } from './reportState.ts';
import {
  atomicOf,
  childrenTasks,
  compositeMatches,
  currentCycleOf,
  selectAtomicTasks,
  selectUpperTasks,
  type ReportFilter,
} from './reportFilter.ts';

export interface ReportTotals {
  tasks: number;
  minutes: number;
  workDays: number;
}

export interface ReportTimelinePoint {
  day: DateOnly;
  created: number;
  closed: number;
  reopened: number;
}

export interface ReportWorkType {
  workTypeId: ID;
  name: string;
  minutes: number;
  tasks: number;
}

export interface ReportDuration {
  taskId: ID;
  key: string | null;
  title: string;
  start: DateOnly | null;
  end: DateOnly | null;
  workDays: number;
  minutes: number;
  level: 'upper' | 'atomic';
}

export interface ReportReturn {
  taskId: ID;
  key: string | null;
  title: string;
  at: DateOnly;
  kind: 'reopened' | 'paused';
  /** Length of the interruption in calendar days; null when it is not finished. */
  days: number | null;
}

export interface ReportAvailability {
  employeeId: ID;
  day: DateOnly;
  /** Real free capacity: the available minutes minus all assigned work of the employee. */
  freeMin: number;
  /** Residual of the selected sample: the available minutes minus the selected work only. */
  selectionFreeMin: number;
  /** The day holds a calculated estimate, not a fixed duration. */
  estimated: boolean;
}

/** Plan and fact of an atomic task of the selection. */
export interface ReportPlanFact {
  taskId: ID;
  key: string | null;
  title: string;
  /** The initial plan fixed at the first placement. */
  initialStart: DateOnly | null;
  initialEnd: DateOnly | null;
  /** The current plan boundaries of the current cycle. */
  currentStart: DateOnly | null;
  currentEnd: DateOnly | null;
  /** Known actual start; null when the task never moved to work. */
  actualStart: DateOnly | null;
  /** Actual closing date of the current cycle; null while the task is open. */
  actualClose: DateOnly | null;
  /** Shift of the current plan start against the initial one in calendar days. */
  shiftDays: number | null;
}

/** Statuses and transitions of one level of the report (C5.5). */
export interface ReportLevelStatus {
  open: number;
  active: number;
  paused: number;
  closed: number;
  /** Tasks of the level created inside the period. */
  created: number;
  /** Tasks of the level closed inside the period. */
  closedInPeriod: number;
}

export interface Report {
  from: DateOnly;
  to: DateOnly;
  upper: ReportTotals;
  atomic: ReportTotals;
  /** Tasks of the selection without any plan: they are shown separately. */
  withoutPlan: { upper: number; atomic: number };
  timeline: ReportTimelinePoint[];
  /** Statuses and transitions of both levels of the selection. */
  levels: { upper: ReportLevelStatus; atomic: ReportLevelStatus };
  /** Graph of the transitions of both levels of the selection. */
  timelines: { upper: ReportTimelinePoint[]; atomic: ReportTimelinePoint[] };
  utilization: ReturnType<typeof utilization>;
  workTypes: ReportWorkType[];
  durations: ReportDuration[];
  returns: ReportReturn[];
  availability: ReportAvailability[];
  planFact: ReportPlanFact[];
}

interface TaskWork {
  taskId: ID;
  minutes: number;
  workDays: number;
  cycleIds: Set<ID>;
}

/** Whether the task has no plan at all: such a task is reported explicitly. */
function withoutPlan(ws: Workspace, taskId: ID): boolean {
  const current = ws.cycles
    .filter((cycle) => cycle.taskId === taskId)
    .sort((a, b) => b.sequence - a.sequence)[0];
  if (!current) return true;
  return current.periods.length === 0;
}

/** Span of the cycles that carry the work: the first and the last planned day. */
function spanOfCycles(
  ws: Workspace,
  cycleIds: Set<ID>,
): { start: DateOnly | null; end: DateOnly | null; workDays: number } {
  let start: DateOnly | null = null;
  let end: DateOnly | null = null;
  let workDays = 0;
  for (const cycle of ws.cycles) {
    if (!cycleIds.has(cycle.id)) continue;
    for (const period of cycle.periods) {
      if (start === null || period.start < start) start = period.start;
      if (end === null || period.end > end) end = period.end;
      workDays += period.workDays;
    }
  }
  return { start, end, workDays };
}

/** Build the report of the analytics for the selected period and filters. */
export function makeReport(ws: Workspace, filter: ReportFilter): Report {
  const cal = effectiveCalendar(ws);
  // One allocation pass, one calendar day index and one set of statuses serve
  // every block of the report: utilization, availability, the graph and both
  // levels reuse them instead of resolving the calendar and cycles again.
  const allocations = collectAllocations(ws, cal);
  const statuses = statusesAt(ws, filter.to);
  const dayIndex = indexCalendarDays(cal, filter.from, filter.to);
  const taskById = new Map(ws.tasks.map((task) => [task.id, task]));
  const atomicById = new Map(ws.atomics.map((atomic) => [atomic.taskId, atomic]));

  // The work of the period is collected from all cycles of every task:
  // closed cycles give their frozen days, open cycles are allocated first and
  // only then cut by the period. Zero-minute days stay in the duration.
  const allPeriodTaskIds = new Set<ID>();
  const workByTask = new Map<ID, TaskWork>();
  for (const entry of allocations) {
    if (entry.day < filter.from || entry.day > filter.to) continue;
    const task = taskById.get(entry.taskId);
    if (!task || task.trashGroupId || task.kind !== 'atomic') continue;
    allPeriodTaskIds.add(entry.taskId);
    const atomic = atomicById.get(entry.taskId);
    if (!atomic) continue;
    if (!allocationMatches(ws, atomic, entry.employeeId, filter, statuses)) continue;
    const cell = workByTask.get(entry.taskId) ?? {
      taskId: entry.taskId,
      minutes: 0,
      workDays: 0,
      cycleIds: new Set<ID>(),
    };
    cell.minutes += entry.minutes;
    cell.workDays += 1;
    cell.cycleIds.add(entry.cycleId);
    workByTask.set(entry.taskId, cell);
  }

  // Every task is counted once by its ID, even when two cycles of it carry
  // the work of the period (the 16 h and the 4 h of the same task).
  const upperSelected = selectUpperTasks(ws, filter);
  const atomicSelected = selectAtomicTasks(ws, filter);
  const upperEventIds = new Set(upperSelected.map((task) => task.id));
  const atomicEventIds = new Set(atomicSelected.map((task) => task.id));
  const eventIds = new Set<ID>([...upperEventIds, ...atomicEventIds]);
  const atomicTasks: Task[] = [];
  for (const task of ws.tasks) {
    if (task.kind !== 'atomic' || task.trashGroupId) continue;
    if (workByTask.has(task.id)) atomicTasks.push(task);
  }
  const upperTasks: Task[] = [];
  for (const task of ws.tasks) {
    if (task.trashGroupId) continue;
    if (task.kind === 'atomic') {
      if (task.parentId === null && workByTask.has(task.id)) upperTasks.push(task);
      continue;
    }
    if (!compositeMatches(ws, filter, task.id, statuses)) continue;
    const children = childrenTasks(ws, task.id);
    // An empty parent stays in the upper row even without a plan.
    if (children.length === 0 || children.some((child) => allPeriodTaskIds.has(child.id))) {
      upperTasks.push(task);
    }
  }
  // The tasks without a plan are outside the counters of the period and are
  // reported separately, so the absence of a plan is never silent.
  const upperWithoutPlan = upperSelected.filter(
    (task) =>
      task.kind !== 'composite' &&
      withoutPlan(ws, task.id),
  ).length;
  const atomicWithoutPlan = atomicSelected.filter((t) => withoutPlan(ws, t.id)).length;

  // The upper level counts the parent once: the hours of its children are not
  // doubled. The hours of a parent are the hours of the children of the
  // selection, so the filters keep the same meaning on both levels.
  const upperMinutes = upperTasks.reduce((sum, task) => {
    if (task.kind === 'composite') {
      const children = childrenTasks(ws, task.id);
      return sum + children.reduce((acc, child) => acc + (workByTask.get(child.id)?.minutes ?? 0), 0);
    }
    return sum + (workByTask.get(task.id)?.minutes ?? 0);
  }, 0);
  const atomicMinutes = atomicTasks.reduce((sum, task) => sum + (workByTask.get(task.id)?.minutes ?? 0), 0);

  const upperWorkDays = upperTasks.reduce((sum, task) => {
    if (task.kind === 'composite') {
      const children = childrenTasks(ws, task.id);
      return sum + children.reduce((acc, child) => acc + (workByTask.get(child.id)?.workDays ?? 0), 0);
    }
    return sum + (workByTask.get(task.id)?.workDays ?? 0);
  }, 0);
  const atomicWorkDays = atomicTasks.reduce((sum, task) => sum + (workByTask.get(task.id)?.workDays ?? 0), 0);

  // The events of the period use one selection: all tasks matching the filters,
  // whether their plan falls into the period or not.
  const timeline = levelTimeline(ws, eventIds, filter, dayIndex.days);

  // Structure of the work by the reference of work types: the hours are counted once.
  const typeCells = new Map<ID, { minutes: number; tasks: Set<ID> }>();
  for (const task of atomicTasks) {
    const workTypeId = atomicOf(ws, task.id)?.workTypeId ?? null;
    if (workTypeId === null) continue;
    const cell = typeCells.get(workTypeId) ?? { minutes: 0, tasks: new Set<ID>() };
    cell.minutes += workByTask.get(task.id)?.minutes ?? 0;
    cell.tasks.add(task.id);
    typeCells.set(workTypeId, cell);
  }
  const workTypes: ReportWorkType[] = [...typeCells.entries()]
    .map(([workTypeId, cell]) => ({
      workTypeId,
      name: ws.workTypes.find((w) => w.id === workTypeId)?.name ?? 'Без типа',
      minutes: cell.minutes,
      tasks: cell.tasks.size,
    }))
    .sort((a, b) => b.minutes - a.minutes);

  // Durations of the work: atomic tasks and composite parents of the selection.
  const durations: ReportDuration[] = [];
  for (const task of atomicTasks) {
    const work = workByTask.get(task.id);
    if (!work) continue;
    const span = spanOfCycles(ws, work.cycleIds);
    if (span.start === null) continue;
    durations.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      start: span.start,
      end: span.end,
      workDays: span.workDays,
      minutes: work.minutes,
      level: 'atomic',
    });
  }
  for (const task of upperTasks) {
    if (task.kind !== 'composite') continue;
    const children = childrenTasks(ws, task.id).filter((child) => workByTask.has(child.id));
    if (children.length === 0) continue;
    let start: DateOnly | null = null;
    let end: DateOnly | null = null;
    let workDays = 0;
    let minutes = 0;
    for (const child of children) {
      const work = workByTask.get(child.id);
      if (!work) continue;
      const span = spanOfCycles(ws, work.cycleIds);
      if (span.start !== null && (start === null || span.start < start)) start = span.start;
      if (span.end !== null && (end === null || span.end > end)) end = span.end;
      workDays += span.workDays;
      minutes += work.minutes;
    }
    if (start === null) continue;
    durations.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      start,
      end,
      workDays,
      minutes,
      level: 'upper',
    });
  }

  // Pauses and returns are calculated from the history of the selected tasks.
  const returns = collectReturns(ws, filter, eventIds);

  const loads = utilization(ws, filter, cal, statuses, allocations, dayIndex);
  const availability = collectAvailability(
    ws,
    filter,
    loads,
    allocations,
    statuses,
    cal,
    dayIndex,
  );
  const planFact = collectPlanFact(ws, filter, atomicSelected);

  return {
    from: filter.from,
    to: filter.to,
    upper: { tasks: upperTasks.length, minutes: upperMinutes, workDays: upperWorkDays },
    atomic: { tasks: atomicTasks.length, minutes: atomicMinutes, workDays: atomicWorkDays },
    withoutPlan: { upper: upperWithoutPlan, atomic: atomicWithoutPlan },
    timeline,
    levels: {
      upper: levelCounters(ws, upperTasks, upperEventIds, filter, statuses),
      atomic: levelCounters(ws, atomicTasks, atomicEventIds, filter, statuses),
    },
    timelines: {
      upper: levelTimeline(ws, upperEventIds, filter, dayIndex.days),
      atomic: levelTimeline(ws, atomicEventIds, filter, dayIndex.days),
    },
    utilization: loads,
    workTypes,
    durations,
    returns,
    availability,
    planFact,
  };
}

/**
 * Statuses and transitions of one level of the selection. A composite parent
 * takes the status of its children, an atomic task its own status.
 */
function levelCounters(
  ws: Workspace,
  tasks: Task[],
  eventIds: ReadonlySet<ID>,
  filter: ReportFilter,
  statuses: ReadonlyMap<ID, AtomicStatus>,
): ReportLevelStatus {
  const counters: ReportLevelStatus = {
    open: 0,
    active: 0,
    paused: 0,
    closed: 0,
    created: 0,
    closedInPeriod: 0,
  };
  for (const task of tasks) {
    if (!taskExistsAt(ws, task.id, filter.to)) continue;
    const status = statuses.get(task.id) ?? (task.kind === 'composite' ? 'open' : atomicOf(ws, task.id)?.status ?? 'open');
    counters[status] += 1;
  }
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    if (!eventIds.has(event.entityId)) continue;
    if (event.type === 'created') counters.created += 1;
    else if (event.type === 'closed') counters.closedInPeriod += 1;
  }
  return counters;
}

/** Graph of the transitions of one level of the selection. */
function levelTimeline(
  ws: Workspace,
  ids: ReadonlySet<ID>,
  filter: ReportFilter,
  days: DateOnly[] = eachDay(filter.from, filter.to),
): ReportTimelinePoint[] {
  const points: ReportTimelinePoint[] = days.map((day) => ({
    day,
    created: 0,
    closed: 0,
    reopened: 0,
  }));
  const byDay = new Map(points.map((p) => [p.day, p]));
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    if (!ids.has(event.entityId)) continue;
    const point = byDay.get(event.day);
    if (!point) continue;
    if (event.type === 'created') point.created += 1;
    else if (event.type === 'closed') point.closed += 1;
    else if (event.type === 'reopened') point.reopened += 1;
  }
  return points;
}

/** Order of the journal events for the pairs of pauses and returns. */
function compareEventOrder(a: TaskEvent, b: TaskEvent): number {
  if (a.rev !== b.rev) return a.rev - b.rev;
  if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function eventRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isClosingEvent(event: TaskEvent): boolean {
  if (event.type === 'closed') return true;
  const after = eventRecord(event.after);
  return event.type === 'status_changed' && after?.status === 'closed';
}

/** Pauses and returns of the selected tasks inside the period. */
export function collectReturns(
  ws: Workspace,
  filter: ReportFilter,
  selectedIds?: ReadonlySet<ID>,
): ReportReturn[] {
  const ids =
    selectedIds ??
    new Set<ID>([
      ...selectUpperTasks(ws, filter).map((task) => task.id),
      ...selectAtomicTasks(ws, filter).map((task) => task.id),
    ]);
  const out: ReportReturn[] = [];
  const byTask = new Map<ID, TaskEvent[]>();
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    if (!ids.has(event.entityId)) continue;
    // The closing events are collected as well: they end a pause and a return.
    if (event.type !== 'reopened' && event.type !== 'status_changed' && event.type !== 'closed') continue;
    const list = byTask.get(event.entityId) ?? [];
    list.push(event);
    byTask.set(event.entityId, list);
  }
  for (const [taskId, events] of byTask) {
    const task = ws.tasks.find((t) => t.id === taskId);
    if (!task || task.trashGroupId) continue;
    const sorted = [...events].sort(compareEventOrder);
    for (let i = 0; i < sorted.length; i += 1) {
      const event = sorted[i];
      const before = eventRecord(event.before);
      const after = eventRecord(event.after);
      const reopened =
        event.type === 'reopened' ||
        (event.type === 'status_changed' &&
          before?.status === 'closed' &&
          after?.status !== undefined &&
          after.status !== 'closed');
      if (reopened) {
        const next = sorted.slice(i + 1).find(isClosingEvent);
        out.push({
          taskId,
          key: task.jiraKey,
          title: task.title,
          at: event.day,
          kind: 'reopened',
          days: next ? daysBetween(event.day, next.day) : null,
        });
        continue;
      }
      if (event.type !== 'status_changed' || after?.status !== 'paused' || before?.status === 'paused') continue;
      const next = sorted.slice(i + 1).find((e) => {
        if (isClosingEvent(e)) return true;
        if (e.type !== 'status_changed') return false;
        const nextAfter = eventRecord(e.after);
        return nextAfter?.status !== 'paused';
      });
      out.push({
        taskId,
        key: task.jiraKey,
        title: task.title,
        at: event.day,
        kind: 'paused',
        days: next ? daysBetween(event.day, next.day) : null,
      });
    }
  }
  return out.sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
}

function daysBetween(from: DateOnly, to: DateOnly): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return 0;
  return Math.round((b - a) / 86_400_000);
}

/**
 * Nearest free windows of the employees (C5.4): a day is offered only when
 * the real free capacity of the employee is positive, so already occupied
 * time is never proposed. The residual of the current selection is reported
 * separately and never hides the work of the other tasks.
 */
export function collectAvailability(
  ws: Workspace,
  filter: ReportFilter,
  loads: ReturnType<typeof utilization>,
  allocations: ReturnType<typeof collectAllocations> = collectAllocations(ws, effectiveCalendar(ws)),
  statuses: ReadonlyMap<ID, AtomicStatus> = statusesAt(ws, filter.to),
  cal: ReturnType<typeof effectiveCalendar> = effectiveCalendar(ws),
  dayIndex: CalendarDayIndex = indexCalendarDays(cal, filter.from, filter.to),
): ReportAvailability[] {
  const taskById = new Map(ws.tasks.map((task) => [task.id, task]));
  const atomicById = new Map(ws.atomics.map((atomic) => [atomic.taskId, atomic]));
  const allAssigned = new Map<string, number>();
  const selectedAssigned = new Map<string, number>();
  const estimated = new Set<string>();
  for (const allocation of allocations) {
    if (allocation.day < filter.from || allocation.day > filter.to) continue;
    const key = `${allocation.employeeId}|${allocation.day}`;
    allAssigned.set(key, (allAssigned.get(key) ?? 0) + allocation.minutes);
    if (allocation.estimatedByDuration) estimated.add(key);
    const task = taskById.get(allocation.taskId);
    const atomic = atomicById.get(allocation.taskId);
    if (
      task &&
      !task.trashGroupId &&
      atomic &&
      allocationMatches(ws, atomic, allocation.employeeId, filter, statuses)
    ) {
      selectedAssigned.set(key, (selectedAssigned.get(key) ?? 0) + allocation.minutes);
    }
  }
  const out: ReportAvailability[] = [];
  for (const load of loads) {
    const absent = dayIndex.absentByEmployee.get(load.employeeId);
    for (let position = 0; position < dayIndex.days.length; position += 1) {
      const day = dayIndex.days[position];
      const cap = absent?.has(position) ? 0 : dayIndex.base[position];
      if (cap <= 0) continue;
      const key = `${load.employeeId}|${day}`;
      const free = cap - (allAssigned.get(key) ?? 0);
      if (free <= 0) continue;
      const selectionFree = cap - (selectedAssigned.get(key) ?? 0);
      out.push({
        employeeId: load.employeeId,
        day,
        freeMin: free,
        selectionFreeMin: selectionFree,
        estimated: estimated.has(key),
      });
    }
  }
  return out;
}

/** Boundaries of a sorted list of periods. */
function rangeOfPeriods(periods: Period[]): { start: DateOnly; end: DateOnly } | null {
  if (periods.length === 0) return null;
  const sorted = sortPeriods(periods);
  return { start: sorted[0].start, end: sorted[sorted.length - 1].end };
}

/** The initial plan fixed at the first placement (or the baseline periods). */
function initialPlanOf(
  ws: Workspace,
  atomic: Workspace['atomics'][number],
): { start: DateOnly; end: DateOnly } | null {
  if (atomic.firstPlan && atomic.firstPlan.length > 0) return rangeOfPeriods(atomic.firstPlan);
  const baseline: Period[] = ws.baselinePeriods
    .filter((item) => item.taskId === atomic.taskId)
    .map((item) => ({
      id: `${item.taskId}-baseline-${item.start}`,
      start: item.start,
      end: item.end,
      workDays: item.workDays,
      gapBefore: item.gapBefore,
    }));
  return rangeOfPeriods(baseline);
}

/** Plan-fact rows of the selected atomic tasks of the period. */
function collectPlanFact(ws: Workspace, filter: ReportFilter, tasks: Task[]): ReportPlanFact[] {
  const atomicById = new Map(ws.atomics.map((atomic) => [atomic.taskId, atomic]));
  const closedInPeriod = new Set<ID>();
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    if (isClosingEvent(event)) closedInPeriod.add(event.entityId);
  }
  const overlaps = (range: { start: DateOnly; end: DateOnly } | null): boolean =>
    range !== null && range.start <= filter.to && range.end >= filter.from;
  const inPeriod = (day: DateOnly | null): boolean =>
    day !== null && day >= filter.from && day <= filter.to;
  const out: ReportPlanFact[] = [];
  for (const task of tasks) {
    const atomic = atomicById.get(task.id);
    if (!atomic) continue;
    const cycle = currentCycleOf(ws, task.id);
    const initial = initialPlanOf(ws, atomic);
    const current = rangeOfPeriods(cycle?.periods ?? []);
    const actualStart = atomic.firstStartedOn ?? null;
    const actualClose = atomic.status === 'closed' ? (cycle?.closedOn ?? null) : null;
    const relevant =
      overlaps(initial) ||
      overlaps(current) ||
      inPeriod(actualStart) ||
      inPeriod(actualClose) ||
      closedInPeriod.has(task.id);
    if (!relevant) continue;
    out.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      initialStart: initial?.start ?? null,
      initialEnd: initial?.end ?? null,
      currentStart: current?.start ?? null,
      currentEnd: current?.end ?? null,
      actualStart,
      actualClose,
      shiftDays: initial && current ? daysBetween(initial.start, current.start) : null,
    });
  }
  return out;
}

/** Difference of two periods with the same filters. */
export interface PeriodComparison {
  from: DateOnly;
  to: DateOnly;
  baseFrom: DateOnly;
  baseTo: DateOnly;
  /** Absolute difference of the minutes of both levels. */
  upperMinutesDelta: number;
  atomicMinutesDelta: number;
  /** The same difference in hours, converted once for the screen and the export. */
  upperHoursDelta: number;
  atomicHoursDelta: number;
  upperTasksDelta: number;
  atomicTasksDelta: number;
  /** Relative difference in percent; null when the base is zero. */
  upperMinutesPercent: number | null;
  atomicMinutesPercent: number | null;
  /** The base of the comparison is empty, so only the absolute difference is shown. */
  emptyBase: boolean;
}

/**
 * Comparison of two periods with the same filters (C5.5). With an empty base
 * the absolute difference is shown and the relative one is null instead of an
 * infinite value.
 */
export function comparePeriods(current: Report, base: Report): PeriodComparison {
  const percent = (value: number, previous: number): number | null => {
    if (previous === 0) return null;
    return Math.round(((value - previous) / previous) * 1000) / 10;
  };
  const emptyBase = base.upper.minutes === 0 && base.atomic.minutes === 0;
  const upperMinutesDelta = current.upper.minutes - base.upper.minutes;
  const atomicMinutesDelta = current.atomic.minutes - base.atomic.minutes;
  const toHours = (minutes: number): number => Math.round((minutes / 60) * 10) / 10;
  return {
    from: current.from,
    to: current.to,
    baseFrom: base.from,
    baseTo: base.to,
    upperMinutesDelta,
    atomicMinutesDelta,
    upperHoursDelta: toHours(upperMinutesDelta),
    atomicHoursDelta: toHours(atomicMinutesDelta),
    upperTasksDelta: current.upper.tasks - base.upper.tasks,
    atomicTasksDelta: current.atomic.tasks - base.atomic.tasks,
    upperMinutesPercent: percent(current.upper.minutes, base.upper.minutes),
    atomicMinutesPercent: percent(current.atomic.minutes, base.atomic.minutes),
    emptyBase,
  };
}
