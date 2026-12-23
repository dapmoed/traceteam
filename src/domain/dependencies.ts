/** FS dependencies: edge validation, schedule warnings and deadline risk (T18, C5, §5). */
import type { Cycle, DateOnly, ID, Task, ValidationIssue, Warning, Workspace } from './model.ts';
import { sortPeriods } from './model.ts';

export interface EdgeLike {
  predecessorId: ID;
  successorId: ID;
}

export interface DependencyGraph {
  edges: readonly EdgeLike[];
}

export type GraphInput = DependencyGraph | readonly EdgeLike[];

function graphEdges(graph: GraphInput): readonly EdgeLike[] {
  return 'edges' in graph ? (graph as DependencyGraph).edges : (graph as readonly EdgeLike[]);
}

/** True when the directed graph has a path from `from` to `to`. */
export function hasPath(edges: readonly EdgeLike[], from: ID, to: ID): boolean {
  const adj = new Map<ID, ID[]>();
  for (const e of edges) {
    const list = adj.get(e.predecessorId);
    if (list) list.push(e.successorId);
    else adj.set(e.predecessorId, [e.successorId]);
  }
  const stack = [from];
  const seen = new Set<ID>();
  while (stack.length > 0) {
    const cur = stack.pop() as ID;
    if (cur === to) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const next of adj.get(cur) ?? []) stack.push(next);
  }
  return false;
}

/**
 * Validate a new FS edge against the current graph: no self-links, no
 * duplicates and no cycles. Returns an empty array when the edge is allowed.
 */
export function validateEdge(graph: GraphInput, edge: EdgeLike): ValidationIssue[] {
  if (!edge.predecessorId || !edge.successorId) {
    return [{ code: 'INVALID_EDGE', message: 'Не указаны задачи связи', field: 'predecessorId' }];
  }
  if (edge.predecessorId === edge.successorId) {
    return [{ code: 'SELF_EDGE', message: 'Задача не может зависеть от самой себя', field: 'successorId' }];
  }
  const edges = graphEdges(graph);
  if (edges.some((e) => e.predecessorId === edge.predecessorId && e.successorId === edge.successorId)) {
    return [{ code: 'DUPLICATE_EDGE', message: 'Такая связь уже существует', field: 'successorId' }];
  }
  if (hasPath(edges, edge.successorId, edge.predecessorId)) {
    return [{ code: 'CYCLE', message: 'Связь создаёт циклическую зависимость', field: 'successorId' }];
  }
  return [];
}

export interface PeriodBounds {
  firstStart: DateOnly;
  lastEnd: DateOnly;
}

/** First start and last end of the cycle's periods; null when the plan is empty. */
export function periodBounds(cycle: Cycle | null | undefined): PeriodBounds | null {
  if (!cycle || cycle.periods.length === 0) return null;
  const sorted = sortPeriods(cycle.periods);
  return { firstStart: sorted[0].start, lastEnd: sorted[sorted.length - 1].end };
}

function currentCycleOf(ws: Workspace, taskId: ID): Cycle | null {
  const atomic = ws.atomics.find((a) => a.taskId === taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const byLatest = ws.cycles.find((c) => c.id === atomic.latestCycleId);
    if (byLatest) return byLatest;
  }
  const all = ws.cycles.filter((c) => c.taskId === taskId).sort((a, b) => b.sequence - a.sequence);
  return all[0] ?? null;
}

function labelOf(task: Task): string {
  return task.jiraKey ?? task.title;
}

function atomicWarnings(ws: Workspace, task: Task): Warning[] {
  const warnings: Warning[] = [];
  for (const dep of ws.dependencies) {
    if (dep.predecessorId !== task.id && dep.successorId !== task.id) continue;
    const pred = ws.tasks.find((t) => t.id === dep.predecessorId);
    const succ = ws.tasks.find((t) => t.id === dep.successorId);
    // Connections with trashed tasks are preserved but do not take part in FS
    if (!pred || !succ || pred.trashGroupId || succ.trashGroupId) continue;
    const predBounds = periodBounds(currentCycleOf(ws, pred.id));
    const succBounds = periodBounds(currentCycleOf(ws, succ.id));
    const predLabel = labelOf(pred);
    const succLabel = labelOf(succ);
    if (!predBounds || !succBounds) {
      let where: string;
      if (!predBounds && !succBounds) where = 'предшественника и преемника';
      else if (!predBounds) where = `предшественника ${predLabel}`;
      else where = `преемника ${succLabel}`;
      warnings.push({
        code: 'FS_UNDEFINED',
        taskId: task.id,
        message: `Связь ${predLabel} → ${succLabel}: Нет плана у ${where} — срок не определён`,
      });
      continue;
    }
    // FS: completion must be strictly before the first day of the successor
    if (predBounds.lastEnd >= succBounds.firstStart) {
      warnings.push({
        code: 'FS_VIOLATION',
        taskId: task.id,
        day: succBounds.firstStart,
        message: `Связь ${predLabel} → ${succLabel}: завершение ${predBounds.lastEnd} не раньше начала ${succBounds.firstStart}`,
      });
    }
  }
  return warnings;
}

function compositeWarnings(ws: Workspace, task: Task): Warning[] {
  const comp = ws.composites.find((c) => c.taskId === task.id);
  if (!comp || comp.closedOn !== null) return [];
  const children = ws.tasks.filter((t) => t.parentId === task.id && !t.trashGroupId);
  if (children.length === 0) {
    return [
      {
        code: 'PARENT_PLAN_UNDEFINED',
        taskId: task.id,
        message: 'Нет плана у составной задачи: нет подзадач — срок окончания не определён',
      },
    ];
  }
  const missing: string[] = [];
  let parentEnd: DateOnly | null = null;
  for (const child of children) {
    const bounds = periodBounds(currentCycleOf(ws, child.id));
    if (!bounds) {
      missing.push(labelOf(child));
      continue;
    }
    if (!parentEnd || bounds.lastEnd > parentEnd) parentEnd = bounds.lastEnd;
  }
  if (missing.length > 0) {
    return [
      {
        code: 'PARENT_PLAN_UNDEFINED',
        taskId: task.id,
        message: `План родителя неполный: Нет плана у ${missing.join(', ')} — срок окончания не определён`,
      },
    ];
  }
  const warnings: Warning[] = [];
  // Deadline risk is reported separately from FS date conflicts; the date is never changed
  if (parentEnd && parentEnd > comp.deadline) {
    warnings.push({
      code: 'DEADLINE_RISK',
      taskId: task.id,
      day: parentEnd,
      message: `Плановый конец ${parentEnd} позже Agreed deadline ${comp.deadline}`,
    });
  }
  return warnings;
}

/**
 * Schedule warnings for one task:
 * - atomic: FS conflicts (last end of predecessor >= first start of successor)
 *   and undefined FS deadlines when either side has no plan;
 * - composite: undefined parent plan (empty or partial) or plan end later
 *   than Agreed deadline (DEADLINE_RISK, reported separately from FS).
 * Warnings never modify the schedule.
 */
export function scheduleWarnings(ws: Workspace, taskId: ID): Warning[] {
  const task = ws.tasks.find((t) => t.id === taskId);
  if (!task || task.trashGroupId) return [];
  if (task.kind === 'composite') return compositeWarnings(ws, task);
  return atomicWarnings(ws, task);
}
