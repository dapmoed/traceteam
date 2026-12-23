/** Cached read-side selectors for the planner (T19, C4 «кэш одной текущей рабочей выборки»). */
import type {
  Atomic,
  Cycle,
  DateOnly,
  Employee,
  Filter,
  ID,
  Period,
  Range,
  Task,
  Warning,
  WorkCalendar,
  WorkType,
  Workspace,
} from '../domain/model';
import { utilization, type Utilization } from '../domain/allocation';
import { effectiveCalendar } from '../domain/calendar';
import { scheduleWarnings } from '../domain/dependencies';

export interface BacklogItem {
  taskId: ID;
  title: string;
  jiraKey: string | null;
  parentId: ID | null;
  parentKey: string | null;
  parentTitle: string | null;
  workTypeId: ID | null;
  workTypeName: string | null;
  estimateMin: number | null;
  durationDays: number | null;
  employeeId: ID | null;
  employeeName: string | null;
  position: number;
}

export interface BacklogGroup {
  /** Parent task id or `standalone` for top-level atomic works. */
  key: string;
  parentId: ID | null;
  label: string;
  parent: Task | null;
  items: BacklogItem[];
}

export interface PlannerBar {
  taskId: ID;
  cycleId: ID;
  employeeId: ID;
  period: Period;
  task: Task;
  parent: Task | undefined;
  atomic: Atomic;
  workType: WorkType | undefined;
  cycle: Cycle;
}

export interface PlannerData {
  ws: Workspace;
  /** Active (non-archived) employees in grid order. */
  employees: Employee[];
  employeeById: Map<ID, Employee>;
  roleNameById: Record<string, string>;
  taskById: Map<ID, Task>;
  atomicById: Map<ID, Atomic>;
  workTypeById: Map<ID, WorkType>;
  cycleById: Map<ID, Cycle>;
  /** Current (latest) cycle of every atomic work, including closed history cycles. */
  currentCycleByTask: Map<ID, Cycle>;
  /** Effective calendar with only unavailable absence types. */
  calendar: WorkCalendar;
  /** Base backlog list without panel search or filters. */
  backlog: BacklogItem[];
  /** Bars without preview overrides. */
  bars: PlannerBar[];
}

const dataCache = new WeakMap<Workspace, PlannerData>();
const utilizationCache = new WeakMap<Workspace, Map<string, Map<ID, Utilization>>>();

function buildBacklog(ws: Workspace, data: PlannerData): BacklogItem[] {
  const items: BacklogItem[] = [];
  for (const atomic of ws.atomics) {
    if (atomic.status === 'closed') continue;
    const task = data.taskById.get(atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const cycle = data.currentCycleByTask.get(task.id) ?? null;
    if (cycle && (cycle.periods.length > 0 || cycle.closedOn !== null)) continue;
    const parent = task.parentId ? data.taskById.get(task.parentId) : undefined;
    const employee = cycle?.employeeId ? data.employeeById.get(cycle.employeeId) : undefined;
    items.push({
      taskId: task.id,
      title: task.title,
      jiraKey: task.jiraKey,
      parentId: task.parentId,
      parentKey: parent?.jiraKey ?? null,
      parentTitle: parent?.title ?? null,
      workTypeId: atomic.workTypeId ?? null,
      workTypeName: atomic.workTypeId ? data.workTypeById.get(atomic.workTypeId)?.name ?? null : null,
      estimateMin: cycle?.estimateMin ?? null,
      durationDays: cycle?.requestedDays ?? null,
      employeeId: cycle?.employeeId ?? null,
      employeeName: employee?.fullName ?? null,
      position: task.position,
    });
  }
  items.sort((a, b) => a.position - b.position || a.title.localeCompare(b.title, 'ru'));
  return items;
}

function buildBars(ws: Workspace, data: PlannerData, overrides?: ReadonlyMap<ID, Cycle> | null): PlannerBar[] {
  const bars: PlannerBar[] = [];
  for (const atomic of ws.atomics) {
    const task = data.taskById.get(atomic.taskId);
    if (!task || task.trashGroupId) continue;
    const baseCycle = data.currentCycleByTask.get(task.id);
    if (!baseCycle) continue;
    const cycle = overrides?.get(baseCycle.id) ?? baseCycle;
    if (!cycle.employeeId || cycle.periods.length === 0) continue;
    const parent = task.parentId ? data.taskById.get(task.parentId) : undefined;
    const workType = atomic.workTypeId ? data.workTypeById.get(atomic.workTypeId) : undefined;
    for (const period of cycle.periods) {
      bars.push({
        taskId: task.id,
        cycleId: cycle.id,
        employeeId: cycle.employeeId,
        period,
        task,
        parent,
        atomic,
        workType,
        cycle,
      });
    }
  }
  return bars;
}

function buildPlannerData(ws: Workspace): PlannerData {
  const taskById = new Map(ws.tasks.map((t) => [t.id, t]));
  const atomicById = new Map(ws.atomics.map((a) => [a.taskId, a]));
  const workTypeById = new Map(ws.workTypes.map((w) => [w.id, w]));
  const employeeById = new Map(ws.employees.map((e) => [e.id, e]));
  const cycleById = new Map(ws.cycles.map((c) => [c.id, c]));
  const currentCycleByTask = new Map<ID, Cycle>();
  for (const atomic of ws.atomics) {
    if (atomic.latestCycleId) {
      const latest = cycleById.get(atomic.latestCycleId);
      if (latest && latest.taskId === atomic.taskId) {
        currentCycleByTask.set(atomic.taskId, latest);
        continue;
      }
    }
    const all = ws.cycles.filter((c) => c.taskId === atomic.taskId).sort((a, b) => b.sequence - a.sequence);
    if (all[0]) currentCycleByTask.set(atomic.taskId, all[0]);
  }
  const data: PlannerData = {
    ws,
    employees: ws.employees.filter((e) => !e.archivedAt),
    employeeById,
    roleNameById: Object.fromEntries(ws.roles.map((r) => [r.id, r.name])),
    taskById,
    atomicById,
    workTypeById,
    cycleById,
    currentCycleByTask,
    calendar: effectiveCalendar(ws),
    backlog: [],
    bars: [],
  };
  data.backlog = buildBacklog(ws, data);
  data.bars = buildBars(ws, data);
  return data;
}

/** Cached planner lookups for the given immutable workspace snapshot. */
export function selectPlannerData(ws: Workspace): PlannerData {
  let cached = dataCache.get(ws);
  if (!cached) {
    cached = buildPlannerData(ws);
    dataCache.set(ws, cached);
  }
  return cached;
}

/**
 * Bars of the current cycle of every task outside the trash. Closed current
 * cycles stay visible as history. Preview overrides replace cycle assignment
 * and periods, e.g. while dragging a bar or placing an item from the backlog.
 */
export function selectPlannerBars(ws: Workspace, overrides?: ReadonlyMap<ID, Cycle> | null): PlannerBar[] {
  const data = selectPlannerData(ws);
  if (!overrides || overrides.size === 0) return data.bars;
  return buildBars(ws, data, overrides);
}

/** Unclosed atomic works whose current cycle has no periods (C2, §8.2). */
export function selectBacklogItems(ws: Workspace, employeeId?: ID | null): BacklogItem[] {
  const items = selectPlannerData(ws).backlog;
  if (!employeeId) return items;
  return items.filter((item) => item.employeeId === employeeId);
}

export interface BacklogFilterOptions {
  query?: string;
  employeeId?: ID | null;
  workTypeId?: ID | null;
}

/** Search and filters of the «Без плана» panel. */
export function filterBacklogItems(items: readonly BacklogItem[], filter: BacklogFilterOptions = {}): BacklogItem[] {
  const q = (filter.query ?? '').trim().toLowerCase();
  return items.filter((item) => {
    if (filter.employeeId && item.employeeId !== filter.employeeId) return false;
    if (filter.workTypeId && item.workTypeId !== filter.workTypeId) return false;
    if (!q) return true;
    const haystack = [item.title, item.jiraKey, item.parentTitle, item.parentKey, item.workTypeName, item.employeeName]
      .filter((v): v is string => Boolean(v))
      .join(' ')
      .toLowerCase();
    return haystack.includes(q);
  });
}

/**
 * Group backlog items by parent context. Partially planned parents show only
 * their free children under the parent header; standalone works go last.
 */
export function groupBacklogItems(ws: Workspace, items: readonly BacklogItem[]): BacklogGroup[] {
  const data = selectPlannerData(ws);
  const groups = new Map<string, BacklogGroup>();
  for (const item of items) {
    const key = item.parentId ?? 'standalone';
    let group = groups.get(key);
    if (!group) {
      const parent = item.parentId ? data.taskById.get(item.parentId) ?? null : null;
      const label = parent
        ? `${parent.jiraKey ? `${parent.jiraKey} ` : ''}${parent.title}`
        : item.parentId
          ? 'Без родителя'
          : 'Без подзадач';
      group = { key, parentId: item.parentId, label, parent, items: [] };
      groups.set(key, group);
    }
    group.items.push(item);
  }
  return [...groups.values()].sort((a, b) => {
    if (a.parentId === null && b.parentId === null) return 0;
    if (a.parentId === null) return 1;
    if (b.parentId === null) return -1;
    const pa = a.parent?.position ?? 0;
    const pb = b.parent?.position ?? 0;
    return pa - pb || a.label.localeCompare(b.label, 'ru');
  });
}

/**
 * Warnings that explain a conflict after a plan change: the task itself
 * (all FS edges where it participates) and, for a child, the composite
 * parent's deadline risk (a partially planned parent is not a conflict).
 */
export function selectPlannerWarnings(ws: Workspace, taskId: ID): Warning[] {
  const data = selectPlannerData(ws);
  const seen = new Set<string>();
  const out: Warning[] = [];
  const add = (warnings: readonly Warning[]) => {
    for (const warning of warnings) {
      const key = `${warning.code}|${warning.taskId ?? ''}|${warning.message}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(warning);
    }
  };
  add(scheduleWarnings(ws, taskId));
  const task = data.taskById.get(taskId);
  if (task?.parentId) {
    const parent = data.taskById.get(task.parentId);
    if (parent?.kind === 'composite') {
      add(scheduleWarnings(ws, parent.id).filter((w) => w.code === 'DEADLINE_RISK'));
    }
  }
  return out;
}

/** Utilization per active employee for the visible planner range (C5.4). */
export function selectPlannerUtilization(ws: Workspace, range: Range): Map<ID, Utilization> {
  const data = selectPlannerData(ws);
  let byRange = utilizationCache.get(ws);
  if (!byRange) {
    byRange = new Map();
    utilizationCache.set(ws, byRange);
  }
  const key = `${range.start}|${range.end}`;
  let cached = byRange.get(key);
  if (!cached) {
    const filter: Filter = {
      from: range.start,
      to: range.end,
      employeeIds: [],
      roleIds: [],
      workTypeIds: [],
      statuses: [],
    };
    const rows = utilization(ws, filter, data.calendar as WorkCalendar);
    cached = new Map(rows.map((row) => [row.employeeId, row]));
    byRange.set(key, cached);
  }
  return cached;
}

/** Day type lookup helper used by the planner grid tests and tooltips. */
export function isPlannerHoliday(data: PlannerData, day: DateOnly): boolean {
  return data.calendar.overrides?.[day]?.kind === 'holiday' || data.calendar.imports?.[day]?.kind === 'holiday';
}
