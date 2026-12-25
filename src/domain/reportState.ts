/**
 * State of the workspace at a day (T29): the snapshot at the end of a period
 * is calculated separately from the daily transition graph (C5.5).
 *
 * The state is reconstructed by rev and ordinal from the event journal. Event
 * records may be partial: only the changed fields are present in `before` and
 * `after`, so every field is taken only when it is actually recorded.
 */
import type { AtomicStatus, DateOnly, ID, TaskEvent, Workspace } from './model.ts';
import { summarize } from './status.ts';

export interface ReportState {
  day: DateOnly;
  created: number;
  closed: number;
  reopened: number;
  openTasks: number;
}

function recordOf(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function isStatus(value: unknown): value is AtomicStatus {
  return value === 'open' || value === 'active' || value === 'paused' || value === 'closed';
}

/** Order of the journal: every operation has a revision and an ordinal inside it. */
function compareEvents(a: TaskEvent, b: TaskEvent): number {
  if (a.rev !== b.rev) return a.rev - b.rev;
  if (a.ordinal !== b.ordinal) return a.ordinal - b.ordinal;
  if (a.day !== b.day) return a.day < b.day ? -1 : 1;
  if (a.at !== b.at) return a.at < b.at ? -1 : 1;
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/** Events connected to the task itself, its atomics and its cycles. */
function eventsByTask(ws: Workspace): Map<ID, TaskEvent[]> {
  const cycleTask = new Map(ws.cycles.map((cycle) => [cycle.id, cycle.taskId]));
  const taskIds = new Set(ws.tasks.map((task) => task.id));
  const map = new Map<ID, TaskEvent[]>();
  const push = (taskId: ID, event: TaskEvent): void => {
    const list = map.get(taskId);
    if (list) list.push(event);
    else map.set(taskId, [event]);
  };
  for (const event of ws.events) {
    if ((event.entityKind === 'task' || event.entityKind === 'atomic') && taskIds.has(event.entityId)) {
      push(event.entityId, event);
    } else if (event.entityKind === 'cycle') {
      const taskId = cycleTask.get(event.entityId);
      if (taskId) push(taskId, event);
    }
  }
  for (const list of map.values()) list.sort(compareEvents);
  return map;
}

/** Undo the events after the day, taking the recorded status from `before`. */
function atomicStatusAt(
  ws: Workspace,
  taskId: ID,
  day: DateOnly,
  events: Map<ID, TaskEvent[]>,
): AtomicStatus {
  const atomic = ws.atomics.find((item) => item.taskId === taskId);
  let status: AtomicStatus = atomic?.status ?? 'open';
  const list = events.get(taskId) ?? [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const event = list[index];
    if (event.day <= day) continue;
    const before = recordOf(event.before);
    if (event.entityKind === 'atomic' && event.entityId === taskId) {
      if (event.type === 'status_changed' || event.type === 'created' || event.type === 'updated') {
        if (before && isStatus(before.status)) {
          status = before.status;
        } else if (event.type === 'status_changed') {
          status = 'open';
        }
      }
    } else if (event.entityKind === 'task' && event.entityId === taskId) {
      if (event.type === 'closed') {
        status = before && isStatus(before.status) ? before.status : 'open';
      } else if (event.type === 'reopened') {
        status = before && isStatus(before.status) ? before.status : 'closed';
      }
    } else if (event.entityKind === 'cycle' && event.type === 'closed') {
      status = before && isStatus(before.status) ? before.status : 'open';
    }
  }
  return status;
}

/** Status of every task at the end of the day; composite status follows its children. */
export function statusesAt(ws: Workspace, day: DateOnly): Map<ID, AtomicStatus> {
  const events = eventsByTask(ws);
  const result = new Map<ID, AtomicStatus>();
  for (const atomic of ws.atomics) {
    result.set(atomic.taskId, atomicStatusAt(ws, atomic.taskId, day, events));
  }
  for (const task of ws.tasks) {
    if (task.kind !== 'composite' || task.trashGroupId) continue;
    // The status of a parent is calculated from all its children outside the
    // trash before any filters (C5.5, §8.4).
    const children = ws.tasks.filter((child) => child.parentId === task.id && !child.trashGroupId);
    const statuses = children.map((child) => result.get(child.id) ?? 'open');
    result.set(task.id, summarize(statuses.map((status) => ({ status }))).status);
  }
  for (const task of ws.tasks) {
    if (result.has(task.id)) continue;
    result.set(task.id, 'open');
  }
  return result;
}

/** Status of one task at the end of the day. */
export function taskStatusAt(ws: Workspace, taskId: ID, day: DateOnly): AtomicStatus {
  const task = ws.tasks.find((item) => item.id === taskId);
  if (!task) return 'open';
  if (task.kind === 'atomic') {
    return atomicStatusAt(ws, taskId, day, eventsByTask(ws));
  }
  const children = ws.tasks.filter((child) => child.parentId === taskId && !child.trashGroupId);
  const statuses = children.map((child) => taskStatusAt(ws, child.id, day));
  return summarize(statuses.map((status) => ({ status }))).status;
}

/** Whether the task already existed at the end of the day. */
export function taskExistsAt(ws: Workspace, taskId: ID, day: DateOnly): boolean {
  const created = ws.events
    .filter((event) => event.entityKind === 'task' && event.entityId === taskId && event.type === 'created')
    .sort(compareEvents);
  if (created.length > 0) return created[0].day <= day;
  const task = ws.tasks.find((item) => item.id === taskId);
  if (!task) return false;
  return task.createdAt.slice(0, 10) <= day;
}

/** Whether the task was closed at the end of the day. */
export function closedAt(ws: Workspace, taskId: ID, day: DateOnly): boolean {
  return taskStatusAt(ws, taskId, day) === 'closed';
}

/** Snapshot of the workspace at the end of the day. */
export function stateAt(ws: Workspace, day: DateOnly): ReportState {
  let created = 0;
  let closed = 0;
  let reopened = 0;
  for (const event of ws.events) {
    if (event.day > day) continue;
    if (event.type === 'created') created += 1;
    else if (event.type === 'closed') closed += 1;
    else if (event.type === 'reopened') reopened += 1;
  }
  const statuses = statusesAt(ws, day);
  const openTasks = ws.tasks.filter((task) => {
    if (task.trashGroupId) return false;
    if (!taskExistsAt(ws, task.id, day)) return false;
    return statuses.get(task.id) !== 'closed';
  }).length;
  return { day, created, closed, reopened, openTasks };
}
