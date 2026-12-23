/** Schedule change decisions: atomic current work only, baseline fixed once (T15/T16). */
import type { Atomic, Context, Cycle, Period, WorkCalendar, Workspace } from '../domain/model';
import { effectiveCalendar } from '../domain/calendar';
import { assertValidPeriods } from '../domain/schedule';
import type { Change, DecidedChangeSet, Result, Write } from './contracts';
import { change, fieldError, finalize, taskCycle, writeUpsert } from './changeset';

export type CycleTransform = (cycle: Cycle, cal: WorkCalendar) => Cycle;

/**
 * Applies a scheduling transform to the current open cycle of an atomic task.
 * Closed tasks/cycles and composite tasks are rejected. On first placement the
 * initial plan and baseline periods are recorded once; later moves, resizes,
 * splits and re-assignments never rewrite the baseline or the estimate.
 */
export function scheduleChange(
  ws: Workspace,
  taskId: string,
  transform: CycleTransform,
  ctx: Context,
  eventType: string,
): Result<DecidedChangeSet> {
  const task = ws.tasks.find((t) => t.id === taskId);
  if (!task) return fieldError('taskId', 'Задача не найдена');
  if (task.kind !== 'atomic') return fieldError('taskId', 'Планировать можно только атомарную задачу');
  if (task.trashGroupId) return fieldError('taskId', 'Задача недоступна');
  const atomic = ws.atomics.find((a) => a.taskId === taskId);
  if (!atomic) return fieldError('taskId', 'Атомарная задача не найдена');
  if (atomic.status === 'closed') return fieldError('taskId', 'Закрытую задачу нельзя планировать');
  const cycle = taskCycle(ws, taskId);
  if (!cycle) return fieldError('taskId', 'Цикл задачи не найден');
  if (cycle.closedOn) return fieldError('taskId', 'Закрытый цикл нельзя изменить');
  // Only the current cycle is editable: if a newer cycle exists, a stale id must not be touched
  const newer = ws.cycles.some((c) => c.taskId === taskId && c.sequence > cycle.sequence);
  if (newer) return fieldError('taskId', 'Изменять можно только текущий цикл задачи');
  const cal = effectiveCalendar(ws);
  let updated: Cycle;
  try {
    updated = transform(cycle, cal);
    assertValidPeriods(updated.periods);
    if (updated.periods.length > 0 && !updated.employeeId) throw new Error('План без исполнителя запрещён');
  } catch (e) {
    return fieldError('taskId', e instanceof Error ? e.message : 'Недопустимое изменение расписания');
  }
  // Only assignment and periods can change through a schedule transform.
  const changed =
    cycle.employeeId !== updated.employeeId || JSON.stringify(cycle.periods) !== JSON.stringify(updated.periods);
  const writes: Write[] = [];
  const changes: Change[] = [];
  if (changed) {
    writes.push(writeUpsert('cycle', updated.id, updated));
    changes.push(
      change(
        'cycle',
        updated.id,
        eventType,
        { employeeId: cycle.employeeId, periods: cycle.periods },
        { employeeId: updated.employeeId, periods: updated.periods },
      ),
    );
  }
  // First placement fixes the initial plan and the baseline exactly once.
  if (updated.employeeId && updated.periods.length > 0) {
    const firstPlan: Period[] = atomic.firstPlan
      ? atomic.firstPlan.map((p) => ({ ...p }))
      : updated.periods.map((p) => ({ ...p }));
    if (!atomic.firstPlan) {
      const updatedAtomic: Atomic = { ...atomic, firstPlan };
      writes.push(writeUpsert('atomic', atomic.taskId, updatedAtomic));
      changes.push(change('atomic', atomic.taskId, 'first_plan_fixed', { firstPlan: null }, { firstPlan }));
    }
    const hasBaseline = ws.baselinePeriods.some((b) => b.taskId === taskId);
    if (!hasBaseline) {
      for (const p of firstPlan) {
        writes.push(
          writeUpsert('baseline_period', `${taskId}-${updated.employeeId}-${p.start}`, {
            taskId,
            employeeId: updated.employeeId,
            start: p.start,
            end: p.end,
            workDays: p.workDays,
            gapBefore: p.gapBefore,
          }),
        );
      }
    }
  }
  return finalize(ws, ctx, writes, changes);
}
