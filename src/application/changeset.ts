/** Shared ChangeSet builders for command decision modules. */
import type { Context, Cycle, Workspace } from '../domain/model';
import { err, ok, type Change, type DecidedChangeSet, type Result, type Write } from './contracts';

export function toRecord<T>(value: T): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

export function writeUpsert(entity: Write['entity'], id: string, data: unknown): Write {
  return { entity, op: 'upsert', id, data: toRecord(data) };
}

export function change(
  entityKind: Change['entityKind'],
  entityId: string,
  type: string,
  before: unknown,
  after: unknown,
  comment?: string | null,
): Change {
  return { entityKind, entityId, type, before, after, comment: comment ?? null };
}

export function fieldError(field: string, message: string): Result<never> {
  return err({ code: 'VALIDATION_ERROR', message, field });
}

export function newId(ctx: Context, index: number, suffix: string): string {
  return ctx.newIds[index] ?? `${ctx.operationId}-${suffix}`;
}

export function finalize(ws: Workspace, ctx: Context, writes: Write[], changes: Change[]): Result<DecidedChangeSet> {
  return ok({
    operationId: ctx.operationId,
    generationId: ws.generationId,
    expectedRev: ws.rev,
    meetingId: ctx.meetingId,
    writes,
    changes,
    at: ctx.now,
    day: ctx.today,
  });
}

export function taskCycle(ws: Workspace, taskId: string): Cycle | null {
  const atomic = ws.atomics.find((a) => a.taskId === taskId);
  if (!atomic) return null;
  if (atomic.latestCycleId) {
    const c = ws.cycles.find((x) => x.id === atomic.latestCycleId);
    if (c) return c;
  }
  const all = ws.cycles.filter((c) => c.taskId === taskId).sort((a, b) => b.sequence - a.sequence);
  return all[0] ?? null;
}
