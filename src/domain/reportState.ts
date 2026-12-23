/**
 * State of the workspace at a day (T29): the snapshot at the end of a period
 * is calculated separately from the daily transition graph (C5.5).
 */
import type { DateOnly, ID, Workspace } from './model.ts';

export interface ReportState {
  day: DateOnly;
  created: number;
  closed: number;
  reopened: number;
  openTasks: number;
}

interface EventLike {
  entityId: ID;
  type: string;
  day: DateOnly;
}

/** Events of a task up to and including the day, in chronological order. */
function eventsOfTask(ws: Workspace, taskId: ID): EventLike[] {
  return ws.events
    .filter((e) => e.entityId === taskId)
    .map((e) => ({ entityId: e.entityId, type: e.type, day: e.day }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
}

/**
 * Whether the task was closed at the day: the last closing or reopening event
 * before the day decides. A reopened task is not closed anymore.
 */
export function closedAt(ws: Workspace, taskId: ID, day: DateOnly): boolean {
  const events = eventsOfTask(ws, taskId).filter((e) => e.day <= day);
  let closed = false;
  for (const event of events) {
    if (event.type === 'closed') closed = true;
    else if (event.type === 'reopened') closed = false;
  }
  return closed;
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
  const openTasks = ws.tasks.filter((t) => {
    if (t.trashGroupId) return false;
    if (t.createdAt.slice(0, 10) > day) return false;
    return !closedAt(ws, t.id, day);
  }).length;
  return { day, created, closed, reopened, openTasks };
}
