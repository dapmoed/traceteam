import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import { effectiveCalendar } from '../../src/domain/calendar';
import { backlogItems } from '../../src/features/planner/Backlog';
import { applyDragToCell, beginDrag, cancelDrag, committedCycle } from '../../src/features/planner/gestures';
import type { Cycle, Period, Workspace } from '../../src/domain/model';

function setup() {
  const ws0 = makeDemo(42, '2026-12-09');
  const task = (key: string) => ws0.tasks.find((t) => t.jiraKey === key)!;
  const employee = (name: string) => ws0.employees.find((e) => e.fullName.startsWith(name))!;
  const adapter = createFakeAdapter(ws0);
  const store = new WorkspaceStore(adapter, ws0);
  const cycleOf = (ws: Workspace, taskId: string): Cycle => {
    const atomic = ws.atomics.find((a) => a.taskId === taskId)!;
    return ws.cycles.find((c) => c.id === atomic.latestCycleId)!;
  };
  return { ws0, task, employee, adapter, store, cycleOf };
}

function covers(periods: readonly Period[], day: string): boolean {
  return periods.some((p) => p.start <= day && p.end >= day);
}

describe('T16 move and unplan commands', () => {
  it('T16 moving a cycle grabbed by its second period shifts every period and frees old dates', async () => {
    const { ws0, task, store, adapter, cycleOf } = setup();
    const target = task('TT-132'); // Смирнов, два периода: 23.11 и 26–27.11
    const before = cycleOf(ws0, target.id);
    const beforeBaseline = ws0.baselinePeriods.filter((b) => b.taskId === target.id);
    expect(before.periods.map((p) => p.start)).toEqual(['2026-11-23', '2026-11-26']);

    const res = await store.dispatch({
      type: 'moveCycle',
      taskId: target.id,
      grabbedDay: '2026-11-26',
      targetDay: '2026-12-07',
      targetEmployeeId: null,
    });
    expect(res.ok).toBe(true);
    // a drag writes only the cycle: no deadline, baseline, estimate or history writes
    expect(adapter.calls.at(-1)?.writes.map((w) => w.entity)).toEqual(['cycle']);
    expect(adapter.calls.at(-1)?.changes.map((c) => c.type)).toEqual(['moved']);
    const ws = adapter.ws();
    const moved = cycleOf(ws, target.id);
    expect(moved.periods.map((p) => [p.start, p.end])).toEqual([
      ['2026-12-02', '2026-12-02'],
      ['2026-12-07', '2026-12-08'],
    ]);
    expect(moved.periods.map((p) => p.workDays)).toEqual([1, 2]);
    expect(moved.periods[1].gapBefore).toBe(2);
    // no residual old dates remain on the calendar
    for (const oldDay of ['2026-11-23', '2026-11-26', '2026-11-27']) {
      expect(covers(moved.periods, oldDay)).toBe(false);
    }
    // estimate, initial plan and baseline are untouched by a move
    expect(moved.estimateMin).toBe(before.estimateMin);
    expect(ws.atomics.find((a) => a.taskId === target.id)!.firstPlan).toEqual(ws0.atomics.find((a) => a.taskId === target.id)!.firstPlan);
    expect(ws.baselinePeriods.filter((b) => b.taskId === target.id)).toEqual(beforeBaseline);
  });

  it('T16 vertical move changes only the current assignee and keeps Agreed deadline and baseline', async () => {
    const { ws0, task, employee, store, adapter, cycleOf } = setup();
    const child = task('TT-127');
    const parent = task('TT-125');
    const siderov = employee('Сидоров');
    const smirnov = employee('Смирнов');
    const beforeBaseline = ws0.baselinePeriods.filter((b) => b.taskId === child.id);

    const res = await store.dispatch({
      type: 'moveCycle',
      taskId: child.id,
      grabbedDay: '2026-12-09',
      targetDay: '2026-12-09',
      targetEmployeeId: smirnov.id,
    });
    expect(res.ok).toBe(true);
    expect(adapter.calls.at(-1)?.writes.map((w) => w.entity)).toEqual(['cycle']);
    const ws = adapter.ws();
    const moved = cycleOf(ws, child.id);
    expect(moved.employeeId).toBe(smirnov.id);
    expect(moved.periods.map((p) => [p.start, p.end])).toEqual([['2026-12-09', '2026-12-11']]);
    expect(moved.estimateMin).toBe(960);
    // baseline keeps the initial assignee and dates
    expect(ws.baselinePeriods.filter((b) => b.taskId === child.id)).toEqual(beforeBaseline);
    expect(ws.baselinePeriods.filter((b) => b.taskId === child.id).every((b) => b.employeeId === siderov.id)).toBe(true);
    // Agreed deadline of the composite parent is not recalculated by a drag
    const composite = ws.composites.find((c) => c.taskId === parent.id)!;
    const compositeBefore = ws0.composites.find((c) => c.taskId === parent.id)!;
    expect(composite.deadline).toBe(compositeBefore.deadline);
    expect(composite.initialDeadline).toBe(compositeBefore.initialDeadline);
    expect(composite.deadline).toBe('2026-12-18');
    // other cycles (including closed history) stay identical
    const untouched = ws0.cycles.filter((c) => c.id !== moved.id);
    for (const c of untouched) {
      expect(ws.cycles.find((x) => x.id === c.id)).toEqual(c);
    }
  });

  it('T16 unplan clears only the current plan and assignee and returns exactly one backlog entry', async () => {
    const { ws0, task, employee, store, adapter, cycleOf } = setup();
    const target = task('TT-127');
    const smirnov = employee('Смирнов');
    const childBefore = cycleOf(ws0, target.id);
    const atomicBefore = ws0.atomics.find((a) => a.taskId === target.id)!;
    const baselineBefore = ws0.baselinePeriods.filter((b) => b.taskId === target.id);
    const closedBefore = ws0.cycles.filter((c) => c.closedOn !== null);

    expect(backlogItems(ws0).some((i) => i.taskId === target.id)).toBe(false);

    const unplanRes = await store.dispatch({ type: 'unplanTask', taskId: target.id });
    expect(unplanRes.ok).toBe(true);
    // unplan removes only the current cycle plan/assignee: no estimate, baseline or status writes
    expect(adapter.calls.at(-1)?.writes.map((w) => w.entity)).toEqual(['cycle']);
    expect(adapter.calls.at(-1)?.changes.map((c) => c.type)).toEqual(['unplanned']);
    const ws = adapter.ws();
    // The history gains the unplanned event; prior events stay intact (matches Rust transaction).
    expect(ws.events.slice(0, ws0.events.length)).toEqual(ws0.events);
    expect(ws.events.at(-1)?.type).toBe('unplanned');
    expect(ws.events.at(-1)?.entityKind).toBe('cycle');
    expect(ws.events.at(-1)?.entityId).toBe(childBefore.id);
    const unplanned = cycleOf(ws, target.id);
    expect(unplanned.periods).toEqual([]);
    expect(unplanned.employeeId).toBeNull();
    expect(unplanned.estimateMin).toBe(childBefore.estimateMin);
    expect(unplanned.id).toBe(childBefore.id);
    expect(unplanned.taskId).toBe(childBefore.taskId);
    // status, first plan, baseline and history are preserved
    expect(ws.atomics.find((a) => a.taskId === target.id)!.status).toBe(atomicBefore.status);
    expect(ws.atomics.find((a) => a.taskId === target.id)!.firstPlan).toEqual(atomicBefore.firstPlan);
    expect(ws.baselinePeriods.filter((b) => b.taskId === target.id)).toEqual(baselineBefore);
    for (const closed of closedBefore) {
      expect(ws.cycles.find((c) => c.id === closed.id)).toEqual(closed);
    }
    // «Без плана» contains a single entry for this task
    expect(backlogItems(ws).filter((i) => i.taskId === target.id)).toHaveLength(1);

    // placing back restores the plan without creating a second baseline entry
    const placeRes = await store.dispatch({ type: 'placeCycle', taskId: target.id, employeeId: smirnov.id, start: '2026-12-14' });
    expect(placeRes.ok).toBe(true);
    const ws2 = adapter.ws();
    const restored = cycleOf(ws2, target.id);
    expect(restored.employeeId).toBe(smirnov.id);
    // After unplan the duration comes from the preserved estimate (960 min = 2 working days, C5.1)
    expect(restored.periods.map((p) => [p.start, p.end])).toEqual([['2026-12-14', '2026-12-15']]);
    expect(restored.periods[0].workDays).toBe(2);
    expect(restored.estimateMin).toBe(960);
    expect(ws2.baselinePeriods.filter((b) => b.taskId === target.id)).toEqual(baselineBefore);
    expect(backlogItems(ws2).filter((i) => i.taskId === target.id)).toHaveLength(0);
  });

  it('T16 repeated unplan of an already unplanned task changes nothing', async () => {
    const { task, store, adapter, cycleOf } = setup();
    const target = task('TT-127');
    const first = await store.dispatch({ type: 'unplanTask', taskId: target.id });
    expect(first.ok).toBe(true);
    const revAfter = store.getWorkspace().rev;
    const callsAfter = adapter.calls.length;
    const cycleAfter = cycleOf(store.getWorkspace(), target.id);

    const second = await store.dispatch({ type: 'unplanTask', taskId: target.id });
    expect(second.ok).toBe(true);
    expect(store.getWorkspace().rev).toBe(revAfter);
    expect(adapter.calls).toHaveLength(callsAfter);
    expect(cycleOf(store.getWorkspace(), target.id)).toEqual(cycleAfter);
  });

  it('T16 unplan is rejected for closed tasks and composite parents', async () => {
    const { task, store } = setup();
    const closed = task('TT-230');
    const composite = task('TT-125');

    const closedRes = await store.dispatch({ type: 'unplanTask', taskId: closed.id });
    expect(closedRes.ok).toBe(false);
    if (!closedRes.ok) expect(closedRes.error.message).toBe('Закрытую задачу нельзя планировать');

    const compositeRes = await store.dispatch({ type: 'unplanTask', taskId: composite.id });
    expect(compositeRes.ok).toBe(false);
    if (!compositeRes.ok) expect(compositeRes.error.message).toBe('Планировать можно только атомарную задачу');
  });

  it('T16 reopening a closed task starts an empty cycle, then moves only the new cycle', async () => {
    const { ws0, task, employee, store, adapter, cycleOf } = setup();
    const target = task('TT-230');
    const smirnov = employee('Смирнов');
    const oldCycle = cycleOf(ws0, target.id);
    expect(oldCycle.closedOn).not.toBeNull();
    const oldCycleSnapshot = JSON.parse(JSON.stringify(oldCycle)) as Cycle;
    const baselineBefore = ws0.baselinePeriods.filter((b) => b.taskId === target.id);
    expect(backlogItems(ws0).some((i) => i.taskId === target.id)).toBe(false);

    const reopen = await store.dispatch({ type: 'changeStatus', taskId: target.id, to: 'open' });
    expect(reopen.ok).toBe(true);
    const ws1 = adapter.ws();
    const fresh = cycleOf(ws1, target.id);
    expect(fresh.id).not.toBe(oldCycle.id);
    expect(fresh.sequence).toBe(oldCycle.sequence + 1);
    expect(fresh.periods).toEqual([]);
    expect(fresh.employeeId).toBeNull();
    expect(fresh.closedOn).toBeNull();
    expect(ws1.cycles.find((c) => c.id === oldCycle.id)).toEqual(oldCycleSnapshot);
    // the reopened task appears in «Без плана» exactly once
    expect(backlogItems(ws1).filter((i) => i.taskId === target.id)).toHaveLength(1);

    const move = await store.dispatch({
      type: 'moveCycle',
      taskId: target.id,
      grabbedDay: '2026-12-14',
      targetDay: '2026-12-14',
      targetEmployeeId: smirnov.id,
    });
    expect(move.ok).toBe(true);
    const ws2 = adapter.ws();
    const placed = cycleOf(ws2, target.id);
    expect(placed.id).toBe(fresh.id);
    expect(placed.employeeId).toBe(smirnov.id);
    expect(placed.periods.length).toBeGreaterThan(0);
    // the completed cycle keeps its assignee, periods, closing date and history
    expect(ws2.cycles.find((c) => c.id === oldCycle.id)).toEqual(oldCycleSnapshot);
    expect(ws2.baselinePeriods.filter((b) => b.taskId === target.id)).toEqual(baselineBefore);
    expect(backlogItems(ws2).filter((i) => i.taskId === target.id)).toHaveLength(0);
  });

  it('T16 cancelled gesture restores the original cycle exactly', () => {
    const { ws0, task, employee } = setup();
    const target = task('TT-127');
    const siderov = employee('Сидоров');
    const smirnov = employee('Смирнов');
    const atomic = ws0.atomics.find((a) => a.taskId === target.id)!;
    const original = ws0.cycles.find((c) => c.id === atomic.latestCycleId)!;
    const snapshot = JSON.stringify(original);
    const cal = effectiveCalendar(ws0);

    const session = beginDrag({
      kind: 'move',
      taskId: target.id,
      cycleId: original.id,
      periodId: null,
      grabbedDay: '2026-12-10',
      cell: { employeeId: siderov.id, day: '2026-12-10' },
      cycle: original,
    });
    const moved = applyDragToCell(session, { employeeId: smirnov.id, day: '2026-12-14' }, cal);
    expect(moved.lastValid).toBe(true);
    expect(moved.error).toBeNull();
    expect(moved.preview.employeeId).toBe(smirnov.id);
    expect(moved.preview.periods.map((p) => [p.start, p.end])).toEqual([['2026-12-11', '2026-12-15']]);
    expect(committedCycle(moved)).toEqual(moved.preview);

    const cancelled = cancelDrag(moved);
    expect(cancelled.preview).toEqual(original);
    expect(cancelled.preview).toBe(cancelled.original);
    expect(cancelled.target).toBeNull();
    expect(cancelled.lastValid).toBe(false);
    expect(cancelled.error).toBeNull();
    expect(committedCycle(cancelled)).toBeNull();
    expect(JSON.stringify(cancelled.original)).toBe(snapshot);
  });

  it('T16 gesture error keeps the last valid preview and cancels to the original', () => {
    const { ws0, task, employee } = setup();
    const target = task('TT-127');
    const siderov = employee('Сидоров');
    const smirnov = employee('Смирнов');
    const atomic = ws0.atomics.find((a) => a.taskId === target.id)!;
    const original = ws0.cycles.find((c) => c.id === atomic.latestCycleId)!;
    const cal = effectiveCalendar(ws0);

    const bad = beginDrag({
      kind: 'move',
      taskId: target.id,
      cycleId: original.id,
      periodId: null,
      grabbedDay: '2026-12-20',
      cell: { employeeId: siderov.id, day: '2026-12-20' },
      cycle: original,
    });
    const failed = applyDragToCell(bad, { employeeId: smirnov.id, day: '2026-12-14' }, cal);
    expect(failed.lastValid).toBe(false);
    expect(failed.error).toBe('Дата захвата вне периодов работы');
    expect(failed.preview).toEqual(original);
    expect(committedCycle(failed)).toBeNull();
    expect(cancelDrag(failed).preview).toEqual(original);
    expect(siderov.id).toBe(original.employeeId);
  });
});
