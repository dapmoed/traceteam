/** Atomic status transitions, cycle closing and reopening (T13, §8). */
import type {
  Allocation,
  Atomic,
  AtomicStatus,
  Context,
  Cycle,
  DateOnly,
  ID,
  Instant,
  Task,
  WorkCalendar,
} from './model.ts';
import type { AllocationResult } from './allocation.ts';

export class CycleTransitionError extends Error {
  code: string;
  field?: string;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = 'CycleTransitionError';
    this.code = code;
    this.field = field;
  }
}

/** Current state of one atomic task: task row, atomic row and all its cycles. */
export interface TransitionState {
  task: Task;
  atomic: Atomic;
  cycles: Cycle[];
}

/** Real allocation provider; no temporary stub is allowed for planned tasks. */
export type AllocationProvider = (cycle: Cycle, cal: WorkCalendar, standardDayMinutes: number) => AllocationResult;

export interface TransitionDeps {
  calendar?: WorkCalendar;
  standardDayMinutes?: number;
  allocationProvider?: AllocationProvider;
  comment?: string | null;
}

export interface TransitionWrite {
  entity: 'atomic' | 'cycle' | 'frozen_day';
  op: 'upsert';
  id: ID;
  data: Record<string, unknown>;
}

export interface TransitionChange {
  entityKind: 'atomic' | 'cycle';
  entityId: ID;
  type: string;
  before: unknown | null;
  after: unknown | null;
  comment: string | null;
}

/** ChangeSet-compatible result of a status transition (commands add rev/generation). */
export interface TransitionChangeSet {
  operationId: ID;
  meetingId: ID | null;
  at: Instant;
  day: DateOnly;
  writes: TransitionWrite[];
  changes: TransitionChange[];
  atomic: Atomic;
  /** Latest/current cycle after the transition (new empty cycle on reopen). */
  cycle: Cycle;
  /** New cycle when the task is reopened, otherwise null. */
  newCycle: Cycle | null;
  previousCycle: Cycle | null;
}

function toRecord(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function currentCycleOf(state: TransitionState): Cycle {
  const byLatest = state.atomic.latestCycleId ? state.cycles.find((c) => c.id === state.atomic.latestCycleId) : undefined;
  if (byLatest) return byLatest;
  const sorted = [...state.cycles].sort((a, b) => b.sequence - a.sequence);
  if (sorted.length === 0) {
    throw new CycleTransitionError('CYCLE_NOT_FOUND', 'У задачи нет цикла работы');
  }
  return sorted[0];
}

function atomicWrite(atomic: Atomic): TransitionWrite {
  return { entity: 'atomic', op: 'upsert', id: atomic.taskId, data: toRecord(atomic) };
}

function cycleWrite(cycle: Cycle): TransitionWrite {
  return { entity: 'cycle', op: 'upsert', id: cycle.id, data: toRecord(cycle) };
}

function statusChange(before: AtomicStatus, after: AtomicStatus, comment: string | null): TransitionChange {
  return {
    entityKind: 'atomic',
    entityId: '',
    type: 'status_changed',
    before: { status: before },
    after: { status: after },
    comment,
  };
}

/**
 * transition(task, to, ctx) — validates and builds writes/changes for an atomic
 * status change. Closing preserves the current assignment, periods, estimate and
 * freezes allocation (planned tasks require a real allocation provider).
 * Reopening starts an empty cycle with the same taskId and keeps the closed one.
 */
export function transition(
  task: TransitionState,
  to: AtomicStatus,
  ctx: Context,
  deps: TransitionDeps = {},
): TransitionChangeSet {
  const { task: taskRow, atomic } = task;
  if (taskRow.kind !== 'atomic') {
    throw new CycleTransitionError('COMPOSITE_STATUS_AUTO', 'Статус составной задачи вычисляется автоматически', 'status');
  }
  if (taskRow.trashGroupId) {
    throw new CycleTransitionError('TASK_IN_TRASH', 'Задача находится в корзине', 'taskId');
  }
  const prev = atomic.status;
  if (to === prev) {
    throw new CycleTransitionError('VALIDATION_ERROR', 'Статус не изменился', 'to');
  }
  const comment = deps.comment ?? null;
  const current = currentCycleOf(task);

  // ----- Closing -----
  if (to === 'closed') {
    const planned = current.periods.length > 0;
    let frozenAllocation: Allocation[] | null = null;
    const frozenWrites: TransitionWrite[] = [];
    if (planned) {
      if (!deps.allocationProvider) {
        throw new CycleTransitionError(
          'ALLOCATION_PROVIDER_REQUIRED',
          'Закрытие плановой задачи требует расчёта распределения часов',
          'to',
        );
      }
      if (!current.employeeId) {
        throw new CycleTransitionError('VALIDATION_ERROR', 'План без исполнителя запрещён', 'employeeId');
      }
      if (!deps.calendar) {
        throw new CycleTransitionError('CALENDAR_REQUIRED', 'Не передан рабочий календарь для расчёта распределения');
      }
      const allocation = deps.allocationProvider(current, deps.calendar, deps.standardDayMinutes ?? 480);
      frozenAllocation = allocation.days.map((d) => ({ ...d }));
      for (const day of frozenAllocation) {
        frozenWrites.push({
          entity: 'frozen_day',
          op: 'upsert',
          id: `${current.id}:${day.day}`,
          data: toRecord(day),
        });
      }
    }
    const closedCycle: Cycle = { ...current, closedOn: ctx.today, frozenAllocation };
    const nextAtomic: Atomic = { ...atomic, status: 'closed' };
    const writes: TransitionWrite[] = [atomicWrite(nextAtomic), cycleWrite(closedCycle), ...frozenWrites];
    const change = statusChange(prev, 'closed', comment);
    change.entityId = taskRow.id;
    const changes: TransitionChange[] = [
      change,
      {
        entityKind: 'cycle',
        entityId: current.id,
        type: 'closed',
        before: { closedOn: current.closedOn, frozenAllocation: null },
        after: {
          closedOn: ctx.today,
          frozenAllocation: frozenAllocation ? frozenAllocation.length : null,
          employeeId: current.employeeId,
          estimateMin: current.estimateMin,
        },
        comment: null,
      },
    ];
    return {
      operationId: ctx.operationId,
      meetingId: ctx.meetingId,
      at: ctx.now,
      day: ctx.today,
      writes,
      changes,
      atomic: nextAtomic,
      cycle: closedCycle,
      newCycle: null,
      previousCycle: null,
    };
  }

  // ----- Reopening from closed: new empty cycle with the same taskId -----
  if (prev === 'closed') {
    const maxSequence = task.cycles.reduce((m, c) => Math.max(m, c.sequence), current.sequence);
    const sequence = maxSequence + 1;
    const newCycleId = ctx.newIds[0] ?? `${ctx.operationId}-cycle${sequence}`;
    const newCycle: Cycle = {
      id: newCycleId,
      taskId: taskRow.id,
      sequence,
      employeeId: null,
      estimateMin: null,
      requestedDays: null,
      periods: [],
      openedOn: ctx.today,
      closedOn: null,
      frozenAllocation: null,
    };
    const nextAtomic: Atomic = {
      ...atomic,
      status: to,
      latestCycleId: newCycleId,
      firstStartedOn: to === 'active' && !atomic.firstStartedOn ? ctx.today : atomic.firstStartedOn,
    };
    const change = statusChange('closed', to, comment);
    change.entityId = taskRow.id;
    return {
      operationId: ctx.operationId,
      meetingId: ctx.meetingId,
      at: ctx.now,
      day: ctx.today,
      writes: [atomicWrite(nextAtomic), cycleWrite(newCycle)],
      changes: [
        change,
        {
          entityKind: 'cycle',
          entityId: newCycleId,
          type: 'created',
          before: null,
          after: { taskId: taskRow.id, sequence, openedOn: ctx.today },
          comment: null,
        },
      ],
      atomic: nextAtomic,
      cycle: newCycle,
      newCycle,
      previousCycle: current,
    };
  }

  // ----- Ordinary status change: open / active / paused -----
  const nextAtomic: Atomic = {
    ...atomic,
    status: to,
    firstStartedOn: to === 'active' && !atomic.firstStartedOn ? ctx.today : atomic.firstStartedOn,
  };
  const change = statusChange(prev, to, comment);
  change.entityId = taskRow.id;
  return {
    operationId: ctx.operationId,
    meetingId: ctx.meetingId,
    at: ctx.now,
    day: ctx.today,
    writes: [atomicWrite(nextAtomic)],
    changes: [change],
    atomic: nextAtomic,
    cycle: current,
    newCycle: null,
    previousCycle: null,
  };
}
