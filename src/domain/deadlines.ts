/** Agreed deadline, close date and corrections (T14; mvp-decisions, analytics, §8). */
import type { Composite, Context, DateOnly, ID, Instant, Workspace } from './model.ts';
import { isDateOnly } from './model.ts';
import { childrenOf, summarize } from './status.ts';

export class DeadlineError extends Error {
  code: string;
  field?: string;
  constructor(code: string, message: string, field?: string) {
    super(message);
    this.name = 'DeadlineError';
    this.code = code;
    this.field = field;
  }
}

export interface DeadlineResult {
  closed: boolean;
  effectiveClose: DateOnly | null;
  closedOn: DateOnly | null;
  correctedClosedOn: DateOnly | null;
  initialDeadline: DateOnly;
  deadline: DateOnly;
  /** Deadline that was active when the parent was closed (snapshot). */
  deadlineAtClose: DateOnly | null;
  /** Reporting month YYYY-MM derived from the effective close date. */
  reportMonth: string | null;
  /** Effective close <= deadline active at close (equality counts). */
  metCurrent: boolean | null;
  /** Effective close <= initial deadline (equality counts). */
  metInitial: boolean | null;
}

export interface DeadlineWrite {
  entity: 'composite' | 'deadline_change';
  op: 'upsert';
  id: ID;
  data: Record<string, unknown>;
}

export interface DeadlineChange {
  entityKind: 'composite';
  entityId: ID;
  type: string;
  before: unknown | null;
  after: unknown | null;
  comment: string | null;
}

export interface DeadlineChangeSet {
  operationId: ID;
  meetingId: ID | null;
  at: Instant;
  day: DateOnly;
  writes: DeadlineWrite[];
  changes: DeadlineChange[];
  composite: Composite;
}

function toRecord(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

function normalizeComment(comment: string | null | undefined): string | null {
  if (comment === null || comment === undefined) return null;
  if (typeof comment !== 'string') throw new DeadlineError('VALIDATION_ERROR', 'Некорректный комментарий', 'comment');
  const trimmed = comment.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function assertDay(day: unknown, field = 'deadline'): DateOnly {
  if (typeof day !== 'string' || !isDateOnly(day)) {
    throw new DeadlineError('VALIDATION_ERROR', 'Некорректная дата согласованного срока', field);
  }
  return day;
}

/**
 * Renegotiate the current Agreed deadline. initialDeadline is never changed;
 * one operation updates the current deadline, adds one history row and one
 * change event with old/new dates and optional comment. Repeating the same
 * date is a no-op and creates no event.
 */
export function renegotiate(parent: Composite, day: DateOnly, comment: string | null | undefined, ctx: Context): DeadlineChangeSet {
  const nextDay = assertDay(day, 'deadline');
  const cleanComment = normalizeComment(comment);
  const base = { operationId: ctx.operationId, meetingId: ctx.meetingId, at: ctx.now, day: ctx.today };
  if (nextDay === parent.deadline) {
    return { ...base, writes: [], changes: [], composite: parent };
  }
  const updated: Composite = { ...parent, deadline: nextDay };
  const historyId = ctx.newIds[0] ?? `${ctx.operationId}-deadline-change`;
  const eventId = ctx.newIds[1] ?? `${ctx.operationId}-deadline-event`;
  return {
    ...base,
    composite: updated,
    writes: [
      { entity: 'composite', op: 'upsert', id: parent.taskId, data: toRecord(updated) },
      {
        entity: 'deadline_change',
        op: 'upsert',
        id: historyId,
        data: {
          id: historyId,
          taskId: parent.taskId,
          oldDay: parent.deadline,
          newDay: nextDay,
          comment: cleanComment,
          eventId,
        },
      },
    ],
    changes: [
      {
        entityKind: 'composite',
        entityId: parent.taskId,
        type: 'deadline_changed',
        before: { deadline: parent.deadline, initialDeadline: parent.initialDeadline },
        after: { deadline: nextDay, initialDeadline: parent.initialDeadline },
        comment: cleanComment,
      },
    ],
  };
}

/** Effective actual completion date: corrected close date overrides the automatic one. */
export function effectiveClose(parent: Composite): DateOnly | null {
  if (!parent.closedOn) return null;
  return parent.correctedClosedOn ?? parent.closedOn;
}

/**
 * Deadline compliance for a composite parent: compares the effective close date
 * with the deadline snapshot active at close and with the initial deadline.
 */
export function deadlineResult(parent: Composite): DeadlineResult {
  const closed = parent.closedOn !== null;
  const close = effectiveClose(parent);
  const deadlineAtClose = parent.deadlineAtClose ?? (closed ? parent.deadline : null);
  const metCurrent = closed && close !== null ? close <= (deadlineAtClose as DateOnly) : null;
  const metInitial = closed && close !== null ? close <= parent.initialDeadline : null;
  return {
    closed,
    effectiveClose: close,
    closedOn: parent.closedOn,
    correctedClosedOn: parent.correctedClosedOn,
    initialDeadline: parent.initialDeadline,
    deadline: parent.deadline,
    deadlineAtClose,
    reportMonth: close ? close.slice(0, 7) : null,
    metCurrent,
    metInitial,
  };
}

/**
 * Manually correct the actual completion date of a closed composite parent.
 * Only the composite row changes; children, status, progress and agreed
 * deadlines are untouched. The original closedOn stays for history.
 */
export function correctClosedOn(parent: Composite, day: DateOnly | null, ctx: Context): DeadlineChangeSet {
  const base = { operationId: ctx.operationId, meetingId: ctx.meetingId, at: ctx.now, day: ctx.today };
  if (!parent.closedOn) {
    throw new DeadlineError('VALIDATION_ERROR', 'Скорректировать дату можно только у закрытой составной задачи', 'closedOn');
  }
  let nextDay: DateOnly | null = null;
  if (day !== null) {
    if (typeof day !== 'string' || !isDateOnly(day)) {
      throw new DeadlineError('VALIDATION_ERROR', 'Некорректная дата закрытия', 'day');
    }
    nextDay = day;
  }
  if (nextDay === parent.correctedClosedOn) {
    return { ...base, writes: [], changes: [], composite: parent };
  }
  const updated: Composite = { ...parent, correctedClosedOn: nextDay };
  return {
    ...base,
    composite: updated,
    writes: [{ entity: 'composite', op: 'upsert', id: parent.taskId, data: toRecord(updated) }],
    changes: [
      {
        entityKind: 'composite',
        entityId: parent.taskId,
        type: 'closed_on_corrected',
        before: { closedOn: parent.closedOn, correctedClosedOn: parent.correctedClosedOn },
        after: { closedOn: parent.closedOn, correctedClosedOn: nextDay },
        comment: null,
      },
    ],
  };
}

export interface ParentClosureSync {
  composite: Composite;
  writes: DeadlineWrite[];
  changes: DeadlineChange[];
}

/**
 * Recalculates closure of a composite parent from its current children outside
 * trash (including composition changes). All closed → sets closedOn, snapshot
 * deadlineAtClose and clears correction. No longer closed → clears current close
 * date fields while the history snapshot stays in the event journal.
 */
export function syncParentClosure(ws: Workspace, parentId: ID, ctx: Context): ParentClosureSync | null {
  const task = ws.tasks.find((t) => t.id === parentId);
  if (!task || task.kind !== 'composite' || task.trashGroupId) return null;
  const comp = ws.composites.find((c) => c.taskId === parentId);
  if (!comp) return null;
  const children = childrenOf(ws, parentId);
  const summary = summarize(children);
  const shouldBeClosed = summary.status === 'closed';
  if (shouldBeClosed && !comp.closedOn) {
    const workTypeIds = Array.from(new Set(children.map((c) => c.workTypeId).filter((x): x is string => x !== null))).sort();
    const updated: Composite = {
      ...comp,
      closedOn: ctx.today,
      correctedClosedOn: null,
      deadlineAtClose: comp.deadline,
    };
    return {
      composite: updated,
      writes: [{ entity: 'composite', op: 'upsert', id: parentId, data: toRecord(updated) }],
      changes: [
        {
          entityKind: 'composite',
          entityId: parentId,
          type: 'closed',
          before: { closedOn: null, correctedClosedOn: comp.correctedClosedOn, deadlineAtClose: comp.deadlineAtClose },
          after: {
            closedOn: ctx.today,
            correctedClosedOn: null,
            deadlineAtClose: comp.deadline,
            leadAnalystId: comp.leadAnalystId,
            workTypeIds,
          },
          comment: null,
        },
      ],
    };
  }
  if (!shouldBeClosed && (comp.closedOn !== null || comp.correctedClosedOn !== null || comp.deadlineAtClose !== null)) {
    const updated: Composite = {
      ...comp,
      closedOn: null,
      correctedClosedOn: null,
      deadlineAtClose: null,
    };
    return {
      composite: updated,
      writes: [{ entity: 'composite', op: 'upsert', id: parentId, data: toRecord(updated) }],
      changes: [
        {
          entityKind: 'composite',
          entityId: parentId,
          type: 'reopened',
          before: { closedOn: comp.closedOn, correctedClosedOn: comp.correctedClosedOn, deadlineAtClose: comp.deadlineAtClose },
          after: { closedOn: null, correctedClosedOn: null, deadlineAtClose: null },
          comment: null,
        },
      ],
    };
  }
  return null;
}
