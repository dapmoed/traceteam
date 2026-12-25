/**
 * Filters of the analytics: two independent levels (§8.4, C5.5).
 *
 * The upper level holds composite parents and standalone atomic tasks.
 * The atomic level holds standalone tasks and subtasks. The overall total of
 * the two rows is never calculated; every atomic task is counted once.
 */
import type { AtomicStatus, Filter, ID, Task, Workspace } from './model.ts';
import { parentSummary } from './status.ts';
import { statusesAt } from './reportState.ts';

export type ReportFilter = Filter;

export interface ReportOptions {
  from: string;
  to: string;
  employeeIds?: ID[];
  roleIds?: ID[];
  workTypeIds?: ID[];
  statuses?: AtomicStatus[];
}

export function reportFilter(options: ReportOptions): ReportFilter {
  return {
    from: options.from,
    to: options.to,
    employeeIds: options.employeeIds ?? [],
    roleIds: options.roleIds ?? [],
    workTypeIds: options.workTypeIds ?? [],
    statuses: options.statuses ?? [],
  };
}

export function atomicOf(ws: Workspace, taskId: ID) {
  return ws.atomics.find((a) => a.taskId === taskId) ?? null;
}

export function compositeOf(ws: Workspace, taskId: ID) {
  return ws.composites.find((c) => c.taskId === taskId) ?? null;
}

/** Current cycle of a task: the latest one by sequence. */
export function currentCycleOf(ws: Workspace, taskId: ID) {
  const atomic = atomicOf(ws, taskId);
  if (atomic?.latestCycleId) {
    const found = ws.cycles.find((c) => c.id === atomic.latestCycleId);
    if (found) return found;
  }
  return ws.cycles.filter((c) => c.taskId === taskId).sort((a, b) => b.sequence - a.sequence)[0] ?? null;
}

/** Current assignee of a task: the employee of the current cycle. */
export function assigneeOf(ws: Workspace, taskId: ID): ID | null {
  return currentCycleOf(ws, taskId)?.employeeId ?? null;
}

function roleOfEmployee(ws: Workspace, employeeId: ID | null): ID | null {
  if (employeeId === null) return null;
  return ws.employees.find((e) => e.id === employeeId)?.roleId ?? null;
}

/** Employee and role of an atomic task are its own (§8.4). */
function atomicMatches(
  ws: Workspace,
  filter: ReportFilter,
  taskId: ID,
  statuses?: ReadonlyMap<ID, AtomicStatus>,
): boolean {
  const atomic = atomicOf(ws, taskId);
  if (!atomic) return false;
  const cycles = ws.cycles.filter((cycle) => cycle.taskId === taskId && cycle.employeeId !== null);
  if (filter.employeeIds.length > 0) {
    if (!cycles.some((cycle) => filter.employeeIds.includes(cycle.employeeId as ID))) return false;
  }
  if (filter.roleIds.length > 0) {
    const hasRole = cycles.some((cycle) => {
      const roleId = roleOfEmployee(ws, cycle.employeeId);
      return roleId !== null && filter.roleIds.includes(roleId);
    });
    if (!hasRole) return false;
  }
  if (filter.workTypeIds.length > 0) {
    if (atomic.workTypeId === null || !filter.workTypeIds.includes(atomic.workTypeId)) return false;
  }
  if (filter.statuses.length > 0) {
    const status = (statuses ?? statusesAt(ws, filter.to)).get(taskId) ?? atomic.status;
    if (!filter.statuses.includes(status)) return false;
  }
  return true;
}

/**
 * Composite parents: employee and role belong to the lead analyst, the work
 * type means the presence of at least one subtask of that type (§8.4).
 */
export function compositeMatches(
  ws: Workspace,
  filter: ReportFilter,
  taskId: ID,
  statuses?: ReadonlyMap<ID, AtomicStatus>,
): boolean {
  const composite = compositeOf(ws, taskId);
  if (!composite) return false;
  const leadId = composite.leadAnalystId ?? null;
  if (filter.employeeIds.length > 0) {
    if (leadId === null || !filter.employeeIds.includes(leadId)) return false;
  }
  if (filter.roleIds.length > 0) {
    const roleId = roleOfEmployee(ws, leadId);
    if (roleId === null || !filter.roleIds.includes(roleId)) return false;
  }
  if (filter.workTypeIds.length > 0) {
    const children = ws.tasks.filter((t) => t.parentId === taskId && !t.trashGroupId);
    const hasType = children.some((child) => {
      const atomic = atomicOf(ws, child.id);
      return atomic?.workTypeId != null && filter.workTypeIds.includes(atomic.workTypeId);
    });
    if (!hasType) return false;
  }
  if (filter.statuses.length > 0) {
    const status = (statuses ?? statusesAt(ws, filter.to)).get(taskId) ?? parentSummary(ws, taskId).status;
    if (!filter.statuses.includes(status)) return false;
  }
  return true;
}

/** Upper level: composite parents and standalone atomic tasks. */
export function selectUpperTasks(ws: Workspace, filter: ReportFilter): Task[] {
  const statuses = filter.statuses.length > 0 ? statusesAt(ws, filter.to) : undefined;
  const out: Task[] = [];
  for (const task of ws.tasks) {
    if (task.trashGroupId) continue;
    if (task.kind === 'composite') {
      if (compositeMatches(ws, filter, task.id, statuses)) out.push(task);
    } else if (task.parentId === null && atomicMatches(ws, filter, task.id, statuses)) {
      out.push(task);
    }
  }
  return out;
}

/** Atomic level: standalone tasks and subtasks. */
export function selectAtomicTasks(ws: Workspace, filter: ReportFilter): Task[] {
  const statuses = filter.statuses.length > 0 ? statusesAt(ws, filter.to) : undefined;
  const out: Task[] = [];
  for (const task of ws.tasks) {
    if (task.trashGroupId || task.kind !== 'atomic') continue;
    if (atomicMatches(ws, filter, task.id, statuses)) out.push(task);
  }
  return out;
}

/** Children of a composite parent outside the trash. */
export function childrenTasks(ws: Workspace, parentId: ID): Task[] {
  return ws.tasks.filter((t) => t.parentId === parentId && !t.trashGroupId);
}
