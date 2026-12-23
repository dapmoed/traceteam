/** Composite status and progress (T13; mvp-decisions status table, C5.5). */
import type { Atomic, AtomicStatus, ID, Workspace } from './model.ts';

export interface StatusSummary {
  status: AtomicStatus;
  closed: number;
  total: number;
  /** Integer percent of closed children, 0..100. Only closed contributes. */
  percent: number;
}

export interface StatusChild {
  status: AtomicStatus;
}

/**
 * Six rules from the approved table, first matching rule wins:
 * 1) no children → open; 2) all closed → closed; 3) any active → active;
 * 4) any paused (none active) → paused; 5) closed + open only → active;
 * 6) all open → open. Progress is the unweighted share of closed children.
 */
export function summarize(children: ReadonlyArray<StatusChild>): StatusSummary {
  const total = children.length;
  if (total === 0) return { status: 'open', closed: 0, total: 0, percent: 0 };
  let closed = 0;
  let active = 0;
  let paused = 0;
  let open = 0;
  for (const child of children) {
    switch (child.status) {
      case 'closed':
        closed += 1;
        break;
      case 'active':
        active += 1;
        break;
      case 'paused':
        paused += 1;
        break;
      default:
        open += 1;
        break;
    }
  }
  // Only closed atomics contribute; any other status gives 0% for that child.
  const percent = Math.round((closed / total) * 100);
  let status: AtomicStatus;
  if (closed === total) status = 'closed';
  else if (active > 0) status = 'active';
  else if (paused > 0) status = 'paused';
  else if (closed > 0 && open > 0) status = 'active';
  else status = 'open';
  return { status, closed, total, percent };
}

/** Children of a composite outside the trash; filters never affect the calculation. */
export function childrenOf(ws: Workspace, parentId: ID): Atomic[] {
  const childIds = new Set(ws.tasks.filter((t) => t.parentId === parentId && !t.trashGroupId).map((t) => t.id));
  return ws.atomics.filter((a) => childIds.has(a.taskId));
}

/** Computed parent status/progress from current workspace children (recalculated on every call). */
export function parentSummary(ws: Workspace, parentId: ID): StatusSummary {
  return summarize(childrenOf(ws, parentId));
}

export function parentSummaries(ws: Workspace): Map<ID, StatusSummary> {
  const out = new Map<ID, StatusSummary>();
  for (const task of ws.tasks) {
    if (task.kind !== 'composite' || task.trashGroupId) continue;
    out.set(task.id, parentSummary(ws, task.id));
  }
  return out;
}
