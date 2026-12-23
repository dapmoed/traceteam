/** Task tree creation with hierarchy and deadline validation (T11). */
import type { Atomic, Composite, Context, Cycle, DateOnly, ID, Task } from './model.ts';
import { isDateOnly } from './model.ts';

export class TreeValidationError extends Error {
  code: string;
  field?: string;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = 'TreeValidationError';
    this.code = code;
    this.field = field;
  }
}

export interface CreateTreeChildInput {
  title: string;
  description?: string | null;
  jiraKey?: string | null;
  workTypeId?: ID | null;
  employeeId?: ID | null;
  estimateMin?: number | null;
  requestedDays?: number | null;
}

export interface CreateTreeInput extends CreateTreeChildInput {
  deadline?: DateOnly | null;
  initialDeadline?: DateOnly | null;
  leadAnalystId?: ID | null;
  children?: CreateTreeChildInput[];
}

export interface TreeChild {
  task: Task;
  atomic: Atomic;
  cycle: Cycle;
}

export interface TaskTree {
  rootTask: Task;
  /** Present when the root is a composite task. */
  composite: Composite | null;
  /** Present when the root is a standalone atomic task. */
  rootAtomic: Atomic | null;
  rootCycle: Cycle | null;
  children: TreeChild[];
}

function assertTitle(title: string | undefined, field = 'title'): string {
  const clean = (title ?? '').trim();
  if (!clean) throw new TreeValidationError('VALIDATION_ERROR', 'Название не может быть пустым', field);
  return clean;
}

function assertEstimate(estimateMin: number | null | undefined): number | null {
  if (estimateMin === undefined || estimateMin === null) return null;
  if (!Number.isInteger(estimateMin) || estimateMin < 0) {
    throw new TreeValidationError('VALIDATION_ERROR', 'Оценка должна быть неотрицательным целым числом минут', 'estimateMin');
  }
  return estimateMin;
}

function assertRequestedDays(requestedDays: number | null | undefined): number | null {
  if (requestedDays === undefined || requestedDays === null) return null;
  if (!Number.isInteger(requestedDays) || requestedDays <= 0) {
    throw new TreeValidationError('VALIDATION_ERROR', 'Длительность должна быть положительным целым числом дней', 'requestedDays');
  }
  return requestedDays;
}

function nextId(ctx: Context, index: number, suffix: string): ID {
  return ctx.newIds[index] ?? `${ctx.operationId}-${suffix}`;
}

function makeAtomicTree(
  id: ID,
  cycleId: ID,
  input: CreateTreeChildInput,
  parentId: ID | null,
  position: number,
  ctx: Context,
): TreeChild {
  const title = assertTitle(input.title);
  const estimateMin = assertEstimate(input.estimateMin);
  const requestedDays = assertRequestedDays(input.requestedDays);
  const task: Task = {
    id,
    kind: 'atomic',
    parentId,
    title,
    description: input.description ?? null,
    jiraKey: input.jiraKey ? input.jiraKey.trim().toUpperCase() : null,
    position,
    createdAt: ctx.now,
    trashGroupId: null,
  };
  const atomic: Atomic = {
    taskId: id,
    workTypeId: input.workTypeId ?? null,
    status: 'open',
    firstStartedOn: null,
    firstPlan: null,
    latestCycleId: cycleId,
  };
  const cycle: Cycle = {
    id: cycleId,
    taskId: id,
    sequence: 1,
    employeeId: input.employeeId ?? null,
    estimateMin,
    requestedDays,
    periods: [],
    openedOn: ctx.today,
    closedOn: null,
    frozenAllocation: null,
  };
  return { task, atomic, cycle };
}

/**
 * Creates either a standalone atomic task or a composite parent with atomic children.
 * A composite requires an Agreed deadline (initialDeadline defaults to deadline).
 * Only two hierarchy levels are allowed and children are always atomic.
 */
export function createTree(input: CreateTreeInput, ctx: Context): TaskTree {
  const childrenInput = input.children ?? [];
  const rootTitle = assertTitle(input.title);

  if (childrenInput.length > 0) {
    const deadline = input.deadline;
    if (!deadline || !isDateOnly(deadline)) {
      throw new TreeValidationError('VALIDATION_ERROR', 'Требуется согласованный срок Agreed deadline', 'deadline');
    }
    const initialDeadline = input.initialDeadline ?? deadline;
    if (!isDateOnly(initialDeadline)) {
      throw new TreeValidationError('VALIDATION_ERROR', 'Некорректный первоначальный срок', 'initialDeadline');
    }
    const rootId = nextId(ctx, 0, 'task');
    const rootTask: Task = {
      id: rootId,
      kind: 'composite',
      parentId: null,
      title: rootTitle,
      description: input.description ?? null,
      jiraKey: input.jiraKey ? input.jiraKey.trim().toUpperCase() : null,
      position: 0,
      createdAt: ctx.now,
      trashGroupId: null,
    };
    const composite: Composite = {
      taskId: rootId,
      leadAnalystId: input.leadAnalystId ?? null,
      initialDeadline,
      deadline,
      closedOn: null,
      correctedClosedOn: null,
      deadlineAtClose: null,
    };
    const children: TreeChild[] = childrenInput.map((child, i) => {
      const taskId = nextId(ctx, 1 + i * 2, `child${i}`);
      const cycleId = nextId(ctx, 2 + i * 2, `childcycle${i}`);
      return makeAtomicTree(taskId, cycleId, child, rootId, i, ctx);
    });
    return { rootTask, composite, rootAtomic: null, rootCycle: null, children };
  }

  // Standalone atomic task: one title is enough.
  if (input.leadAnalystId !== undefined && input.leadAnalystId !== null) {
    throw new TreeValidationError('VALIDATION_ERROR', 'Ведущий аналитик допустим только у составной задачи', 'leadAnalystId');
  }
  const taskId = nextId(ctx, 0, 'task');
  const cycleId = nextId(ctx, 1, 'cycle');
  const leaf = makeAtomicTree(
    taskId,
    cycleId,
    {
      title: rootTitle,
      description: input.description,
      jiraKey: input.jiraKey,
      workTypeId: input.workTypeId,
      employeeId: input.employeeId,
      estimateMin: input.estimateMin,
      requestedDays: input.requestedDays,
    },
    null,
    0,
    ctx,
  );
  return { rootTask: leaf.task, composite: null, rootAtomic: leaf.atomic, rootCycle: leaf.cycle, children: [] };
}
