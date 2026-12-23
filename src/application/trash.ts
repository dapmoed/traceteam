/** Trash: soft deletion of a task tree, group restore and retention purge (T23, C3). */
import type { Context, ID, Instant, TrashGroup, Workspace } from '../domain/model';

export const DEFAULT_TRASH_RETENTION_DAYS = 30;

export interface TrashPlan {
  /** New group holding the removed tree. */
  group: TrashGroup;
  /** Root of the removed tree. */
  rootId: ID;
  /** Removed tasks: the root first, then its descendants. */
  taskIds: ID[];
}

export interface RestorePlan {
  groupId: ID;
  taskIds: ID[];
  /** Reason why the restore is blocked, or null when it is allowed. */
  blocked: string | null;
}

export interface PurgePlan {
  groups: TrashGroup[];
  taskIds: ID[];
  dependencyIds: ID[];
  noteIds: ID[];
  cycleIds: ID[];
  periodIds: ID[];
  baselineTaskIds: ID[];
}

/** Retention period in days (settings, 30 by default). */
export function trashRetentionDays(ws: Workspace): number {
  const value = ws.settings?.trashRetentionDays;
  return typeof value === 'number' && value >= 0 ? value : DEFAULT_TRASH_RETENTION_DAYS;
}

/**
 * The removed tree: the task itself and every descendant.
 * A task removed earlier keeps its own group and is not taken into the new one.
 */
export function collectTree(ws: Workspace, taskId: ID): ID[] {
  const out: ID[] = [];
  const stack = [taskId];
  const seen = new Set<ID>();
  while (stack.length > 0) {
    const id = stack.pop()!;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    for (const child of ws.tasks.filter((t) => t.parentId === id && !t.trashGroupId)) stack.push(child.id);
  }
  return out;
}

/** Tasks of one trash group. */
export function groupTaskIds(ws: Workspace, groupId: ID): ID[] {
  return ws.tasks.filter((t) => t.trashGroupId === groupId).map((t) => t.id);
}

/** Plan of moving a task tree to the trash. */
export function trashTree(ws: Workspace, taskId: ID, ctx: Context, groupId: ID): TrashPlan | null {
  const task = ws.tasks.find((t) => t.id === taskId);
  if (!task || task.trashGroupId) return null;
  const taskIds = collectTree(ws, taskId);
  const group: TrashGroup = { id: groupId, removedAt: ctx.now, rootId: taskId };
  return { group, rootId: taskId, taskIds };
}

/**
 * Plan of restoring a group. The restore is blocked when a key of the removed work
 * is already used by another (not removed) task: the key stays unique.
 */
export function restoreGroup(ws: Workspace, groupId: ID): RestorePlan {
  const group = ws.trashGroups.find((g) => g.id === groupId);
  const taskIds = groupTaskIds(ws, groupId);
  if (!group || taskIds.length === 0) {
    return { groupId, taskIds: [], blocked: 'Группа корзины не найдена' };
  }
  const trashed = new Set(taskIds);
  for (const id of taskIds) {
    const task = ws.tasks.find((t) => t.id === id);
    const key = task?.jiraKey ?? null;
    if (!key) continue;
    const conflict = ws.tasks.find((t) => t.jiraKey === key && !trashed.has(t.id));
    if (conflict) {
      return {
        groupId,
        taskIds,
        blocked: `Ключ ${key} уже занят задачей «${conflict.title}»`,
      };
    }
  }
  return { groupId, taskIds, blocked: null };
}

/** Instant when the group may be purged. */
export function expiresAt(ws: Workspace, group: TrashGroup): number {
  const days = trashRetentionDays(ws);
  return Date.parse(group.removedAt) + days * 24 * 60 * 60 * 1000;
}

/** Groups whose retention period has expired. */
export function dueGroups(ws: Workspace, now: Instant): TrashGroup[] {
  const limit = Date.parse(now);
  return ws.trashGroups.filter((g) => expiresAt(ws, g) <= limit);
}

/** Days left before the group is purged (0 when it is already due). */
export function daysLeft(ws: Workspace, group: TrashGroup, now: Instant): number {
  const left = expiresAt(ws, group) - Date.parse(now);
  return Math.max(0, Math.ceil(left / (24 * 60 * 60 * 1000)));
}

/**
 * Plan of the retention purge. Only removed records are touched:
 * task notes of the removed work, its dependencies and its cycles.
 * Meeting snapshots, private employee notes and live work are not affected.
 */
export function purgePlan(ws: Workspace, now: Instant): PurgePlan {
  const groups = dueGroups(ws, now);
  const taskIds: ID[] = [];
  const dependencyIds: ID[] = [];
  const noteIds: ID[] = [];
  const cycleIds: ID[] = [];
  const periodIds: ID[] = [];
  const baselineTaskIds: ID[] = [];
  for (const group of groups) {
    const ids = groupTaskIds(ws, group.id);
    for (const id of ids) {
      taskIds.push(id);
      const atomic = ws.atomics.find((a) => a.taskId === id);
      if (atomic) {
        for (const cycle of ws.cycles.filter((c) => c.taskId === id)) {
          cycleIds.push(cycle.id);
          for (const period of cycle.periods) periodIds.push(period.id);
        }
      }
      if (ws.baselinePeriods.some((b) => b.taskId === id)) baselineTaskIds.push(id);
      for (const edge of ws.dependencies) {
        if (edge.predecessorId === id || edge.successorId === id) dependencyIds.push(edge.id);
      }
      for (const note of ws.notes) {
        if (note.scope === 'task' && note.subjectId === id) noteIds.push(note.id);
      }
    }
  }
  return { groups, taskIds, dependencyIds, noteIds, cycleIds, periodIds, baselineTaskIds };
}
