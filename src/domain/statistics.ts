/**
 * Calculations of the analytics (T29).
 *
 * Two independent rows: the upper level (composite parents and standalone
 * atomic tasks) and the atomic level (standalone tasks and subtasks). The
 * overall total of the two rows is never calculated. Every atomic task is
 * counted once, a parent never doubles the hours of its children
 * (docs/design/analytics.md, §8.4, C5.5).
 */
import type { DateOnly, ID, Task, Workspace } from './model.ts';
import { eachDay } from './model.ts';
import { collectAllocations, utilization } from './allocation.ts';
import { capacity, effectiveCalendar } from './calendar.ts';
import { parentSummary } from './status.ts';
import {
  atomicOf,
  childrenTasks,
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
  freeMin: number;
  /** The day holds a calculated estimate, not a fixed duration. */
  estimated: boolean;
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
}

function sumMinutes(map: Map<ID, number>, ids: ID[]): number {
  let total = 0;
  for (const id of ids) total += map.get(id) ?? 0;
  return total;
}

/** Planned minutes of every task of the workspace inside the period. */
function minutesByTask(ws: Workspace, filter: ReportFilter): Map<ID, number> {
  const cal = effectiveCalendar(ws);
  const map = new Map<ID, number>();
  for (const allocation of collectAllocations(ws, cal)) {
    if (allocation.day < filter.from || allocation.day > filter.to) continue;
    map.set(allocation.taskId, (map.get(allocation.taskId) ?? 0) + allocation.minutes);
  }
  return map;
}

/** Planned work days of the periods of the current cycle inside the period. */
function workDaysOfCycle(ws: Workspace, taskId: ID, filter: ReportFilter): number {
  const cycle = currentCycleOf(ws, taskId);
  if (!cycle) return 0;
  return cycle.periods
    .filter((p) => p.start <= filter.to && p.end >= filter.from)
    .reduce((sum, p) => sum + p.workDays, 0);
}

/** Whether the planned work of the task touches the period of the report. */
function touchesPeriod(ws: Workspace, taskId: ID, filter: ReportFilter): boolean {
  const cycle = currentCycleOf(ws, taskId);
  if (!cycle) return false;
  return cycle.periods.some((p) => p.start <= filter.to && p.end >= filter.from);
}

/** Whether the task has no plan at all: such a task is reported explicitly. */
function withoutPlan(ws: Workspace, taskId: ID): boolean {
  const cycle = currentCycleOf(ws, taskId);
  if (!cycle) return true;
  return cycle.periods.length === 0;
}

function spanOf(ws: Workspace, taskId: ID): { start: DateOnly | null; end: DateOnly | null; workDays: number } {
  const cycle = currentCycleOf(ws, taskId);
  if (!cycle || cycle.periods.length === 0) return { start: null, end: null, workDays: 0 };
  let start: DateOnly | null = null;
  let end: DateOnly | null = null;
  for (const period of cycle.periods) {
    if (start === null || period.start < start) start = period.start;
    if (end === null || period.end > end) end = period.end;
  }
  return { start, end, workDays: cycle.periods.reduce((sum, p) => sum + p.workDays, 0) };
}

/** Build the report of the analytics for the selected period and filters. */
export function makeReport(ws: Workspace, filter: ReportFilter): Report {
  const cal = effectiveCalendar(ws);
  const upperSelected = selectUpperTasks(ws, filter);
  const atomicSelected = selectAtomicTasks(ws, filter);

  const minutes = minutesByTask(ws, filter);

  // The counters of the period hold only the tasks whose planned work falls
  // into the period; the tasks without a plan are reported separately.
  const atomicTasks = atomicSelected.filter((t) => touchesPeriod(ws, t.id, filter));
  const upperTasks = upperSelected.filter((task) => {
    if (task.kind !== 'composite') return touchesPeriod(ws, task.id, filter);
    const children = childrenTasks(ws, task.id);
    // An empty parent stays in the upper row even without a plan.
    if (children.length === 0) return true;
    return children.some((c) => touchesPeriod(ws, c.id, filter));
  });
  // The tasks without a plan are outside the counters of the period and are
  // reported separately, so the absence of a plan is never silent.
  const upperWithoutPlan = upperSelected.filter(
    (task) =>
      task.kind !== 'composite' &&
      withoutPlan(ws, task.id),
  ).length;
  const atomicWithoutPlan = atomicSelected.filter((t) => withoutPlan(ws, t.id)).length;
  // Children of the selection that carry the work of the period.
  const atomicIds = new Set(atomicTasks.map((t) => t.id));

  // The upper level counts the parent once: the hours of its children are not
  // doubled. The hours of a parent are the hours of the children of the
  // selection, so the filters keep the same meaning on both levels.
  const upperMinutes = upperTasks.reduce((sum, task) => {
    if (task.kind === 'composite') {
      const children = childrenTasks(ws, task.id).filter((c) => atomicIds.has(c.id));
      return sum + sumMinutes(minutes, children.map((c) => c.id));
    }
    return sum + (minutes.get(task.id) ?? 0);
  }, 0);
  const atomicMinutes = atomicTasks.reduce((sum, task) => sum + (minutes.get(task.id) ?? 0), 0);

  const upperWorkDays = upperTasks.reduce((sum, task) => {
    if (task.kind === 'composite') {
      const children = childrenTasks(ws, task.id).filter((c) => atomicIds.has(c.id));
      return sum + children.reduce((acc, c) => acc + workDaysOfCycle(ws, c.id, filter), 0);
    }
    return sum + workDaysOfCycle(ws, task.id, filter);
  }, 0);
  const atomicWorkDays = atomicTasks.reduce((sum, task) => sum + workDaysOfCycle(ws, task.id, filter), 0);

  // Graph of the transitions of the period: creation, closing and reopening.
  const timeline: ReportTimelinePoint[] = eachDay(filter.from, filter.to).map((day) => ({
    day,
    created: 0,
    closed: 0,
    reopened: 0,
  }));
  const byDay = new Map(timeline.map((p) => [p.day, p]));
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    const point = byDay.get(event.day);
    if (!point) continue;
    if (event.type === 'created') point.created += 1;
    else if (event.type === 'closed') point.closed += 1;
    else if (event.type === 'reopened') point.reopened += 1;
  }

  // Structure of the work by the reference of work types: the hours are counted once.
  const typeCells = new Map<ID, { minutes: number; tasks: Set<ID> }>();
  for (const task of atomicTasks) {
    const workTypeId = atomicOf(ws, task.id)?.workTypeId ?? null;
    if (workTypeId === null) continue;
    const cell = typeCells.get(workTypeId) ?? { minutes: 0, tasks: new Set<ID>() };
    cell.minutes += minutes.get(task.id) ?? 0;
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
    const span = spanOf(ws, task.id);
    if (span.start === null) continue;
    durations.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      start: span.start,
      end: span.end,
      workDays: span.workDays,
      minutes: minutes.get(task.id) ?? 0,
      level: 'atomic',
    });
  }
  for (const task of upperTasks) {
    if (task.kind !== 'composite') continue;
    const children = childrenTasks(ws, task.id).filter((c) => atomicIds.has(c.id));
    if (children.length === 0) continue;
    let start: DateOnly | null = null;
    let end: DateOnly | null = null;
    let workDays = 0;
    for (const child of children) {
      const span = spanOf(ws, child.id);
      if (span.start !== null && (start === null || span.start < start)) start = span.start;
      if (span.end !== null && (end === null || span.end > end)) end = span.end;
      workDays += span.workDays;
    }
    if (start === null) continue;
    durations.push({
      taskId: task.id,
      key: task.jiraKey,
      title: task.title,
      start,
      end,
      workDays,
      minutes: sumMinutes(minutes, children.map((c) => c.id)),
      level: 'upper',
    });
  }

  // Pauses and returns are calculated from the history of the task.
  const returns = collectReturns(ws, filter);

  const loads = utilization(ws, filter, cal);
  const availability = collectAvailability(ws, filter, loads);

  return {
    from: filter.from,
    to: filter.to,
    upper: { tasks: upperTasks.length, minutes: upperMinutes, workDays: upperWorkDays },
    atomic: { tasks: atomicTasks.length, minutes: atomicMinutes, workDays: atomicWorkDays },
    withoutPlan: { upper: upperWithoutPlan, atomic: atomicWithoutPlan },
    timeline,
    levels: {
      upper: levelCounters(ws, upperTasks, filter),
      atomic: levelCounters(ws, atomicTasks, filter),
    },
    timelines: {
      upper: levelTimeline(ws, upperTasks, filter),
      atomic: levelTimeline(ws, atomicTasks, filter),
    },
    utilization: loads,
    workTypes,
    durations,
    returns,
    availability,
  };
}

/**
 * Statuses and transitions of one level of the selection. A composite parent
 * takes the status of its children, an atomic task its own status.
 */
function levelCounters(ws: Workspace, tasks: Task[], filter: ReportFilter): ReportLevelStatus {
  const counters: ReportLevelStatus = {
    open: 0,
    active: 0,
    paused: 0,
    closed: 0,
    created: 0,
    closedInPeriod: 0,
  };
  const ids = new Set(tasks.map((t) => t.id));
  for (const task of tasks) {
    const status =
      task.kind === 'composite'
        ? parentSummary(ws, task.id).status
        : (atomicOf(ws, task.id)?.status ?? 'open');
    counters[status] += 1;
  }
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    if (!ids.has(event.entityId)) continue;
    if (event.type === 'created') counters.created += 1;
    else if (event.type === 'closed') counters.closedInPeriod += 1;
  }
  return counters;
}

/** Graph of the transitions of one level of the selection. */
function levelTimeline(ws: Workspace, tasks: Task[], filter: ReportFilter): ReportTimelinePoint[] {
  const points: ReportTimelinePoint[] = eachDay(filter.from, filter.to).map((day) => ({
    day,
    created: 0,
    closed: 0,
    reopened: 0,
  }));
  const byDay = new Map(points.map((p) => [p.day, p]));
  const ids = new Set(tasks.map((t) => t.id));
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

/** Pauses and returns of the period: pairs of events of the history. */
export function collectReturns(ws: Workspace, filter: ReportFilter): ReportReturn[] {
  const out: ReportReturn[] = [];
  const byTask = new Map<ID, typeof ws.events>();
  for (const event of ws.events) {
    if (event.day < filter.from || event.day > filter.to) continue;
    // The closing events are collected as well: they end a pause and a return.
    if (event.type !== 'reopened' && event.type !== 'status_changed' && event.type !== 'closed') continue;
    const list = byTask.get(event.entityId) ?? [];
    list.push(event);
    byTask.set(event.entityId, list);
  }
  for (const [taskId, events] of byTask) {
    const task = ws.tasks.find((t) => t.id === taskId);
    if (!task || task.trashGroupId) continue;
    const sorted = [...events].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
    for (let i = 0; i < sorted.length; i += 1) {
      const event = sorted[i];
      if (event.type === 'reopened') {
        const next = sorted.slice(i + 1).find((e) => e.type === 'closed');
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
      const after = event.after as { status?: string } | null;
      if (after?.status !== 'paused') continue;
      const next = sorted.slice(i + 1).find((e) => {
        if (e.type === 'closed') return true;
        if (e.type !== 'status_changed') return false;
        const nextAfter = e.after as { status?: string } | null;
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
 * Nearest free windows of the employees: days with a positive difference
 * between the available and the assigned minutes (C5.4). A day without
 * capacity is never announced as free.
 */
export function collectAvailability(
  ws: Workspace,
  filter: ReportFilter,
  loads: ReturnType<typeof utilization>,
): ReportAvailability[] {
  const cal = effectiveCalendar(ws);
  const assigned = new Map<string, number>();
  const estimated = new Set<string>();
  for (const allocation of collectAllocations(ws, cal)) {
    if (allocation.day < filter.from || allocation.day > filter.to) continue;
    const key = `${allocation.employeeId}|${allocation.day}`;
    assigned.set(key, (assigned.get(key) ?? 0) + allocation.minutes);
    if (allocation.estimatedByDuration) estimated.add(key);
  }
  const out: ReportAvailability[] = [];
  for (const load of loads) {
    for (const day of eachDay(filter.from, filter.to)) {
      const cap = capacity(cal, load.employeeId, day);
      if (cap <= 0) continue;
      const key = `${load.employeeId}|${day}`;
      const free = cap - (assigned.get(key) ?? 0);
      if (free <= 0) continue;
      out.push({ employeeId: load.employeeId, day, freeMin: free, estimated: estimated.has(key) });
    }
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
  return {
    from: current.from,
    to: current.to,
    baseFrom: base.from,
    baseTo: base.to,
    upperMinutesDelta: current.upper.minutes - base.upper.minutes,
    atomicMinutesDelta: current.atomic.minutes - base.atomic.minutes,
    upperTasksDelta: current.upper.tasks - base.upper.tasks,
    atomicTasksDelta: current.atomic.tasks - base.atomic.tasks,
    upperMinutesPercent: percent(current.upper.minutes, base.upper.minutes),
    atomicMinutesPercent: percent(current.atomic.minutes, base.atomic.minutes),
    emptyBase,
  };
}
