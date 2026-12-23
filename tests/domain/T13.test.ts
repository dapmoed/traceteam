import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { applyWritesToWorkspace } from '../../src/dev/fakeAdapter';
import { decide } from '../../src/application/commands';
import type { Command } from '../../src/application/contracts';
import { allocate } from '../../src/domain/allocation';
import { effectiveCalendar } from '../../src/domain/calendar';
import { CycleTransitionError, transition, type TransitionState } from '../../src/domain/cycles';
import { parentSummary, summarize } from '../../src/domain/status';
import { cloneWs, type Atomic, type AtomicStatus, type Context, type Cycle, type Task, type Workspace } from '../../src/domain/model';

function ctx(overrides: Partial<Context> = {}): Context {
  return {
    now: '2026-12-09T10:00:00.000Z',
    today: '2026-12-09',
    operationId: 'op-1',
    meetingId: null,
    newIds: [],
    ...overrides,
  };
}

function makeState(overrides: { periods?: Cycle['periods']; employeeId?: string | null; status?: AtomicStatus; firstStartedOn?: string | null } = {}): TransitionState {
  const task: Task = {
    id: 't1',
    kind: 'atomic',
    parentId: null,
    title: 'Задача',
    description: null,
    jiraKey: null,
    position: 0,
    createdAt: '2026-12-01T10:00:00.000Z',
    trashGroupId: null,
  };
  const atomic: Atomic = {
    taskId: 't1',
    workTypeId: null,
    status: overrides.status ?? 'open',
    firstStartedOn: overrides.firstStartedOn ?? null,
    firstPlan: overrides.periods && overrides.periods.length > 0 ? overrides.periods.map((p) => ({ ...p })) : null,
    latestCycleId: 'c1',
  };
  const cycle: Cycle = {
    id: 'c1',
    taskId: 't1',
    sequence: 1,
    employeeId: overrides.employeeId === undefined ? 'emp-1' : overrides.employeeId,
    estimateMin: 480,
    requestedDays: null,
    periods: overrides.periods ?? [],
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
  };
  return { task, atomic, cycles: [cycle] };
}

function applyCommand(ws: Workspace, command: Command, context: Context): { ws: Workspace; changes: Array<{ entityKind: string; type: string; before: unknown; after: unknown }> } {
  const res = decide(ws, command, context);
  if (!res.ok) throw new Error(`command failed: ${res.error.code} ${res.error.message}`);
  return {
    ws: applyWritesToWorkspace(ws, res.value),
    changes: res.value.changes.map((c) => ({ entityKind: c.entityKind, type: c.type, before: c.before, after: c.after })),
  };
}

describe('T13 summary of composite status and progress', () => {
  it('T13 six rules including empty parent and only closed gives 100%', () => {
    const s = (statuses: AtomicStatus[]) => summarize(statuses.map((status) => ({ status })));

    expect(s([])).toEqual({ status: 'open', closed: 0, total: 0, percent: 0 });
    expect(s(['closed', 'closed'])).toEqual({ status: 'closed', closed: 2, total: 2, percent: 100 });
    expect(s(['open'])).toEqual({ status: 'open', closed: 0, total: 1, percent: 0 });
    expect(s(['active'])).toMatchObject({ status: 'active', closed: 0, percent: 0 });
    expect(s(['paused'])).toMatchObject({ status: 'paused', closed: 0, percent: 0 });
    // Rule 3: active has priority over paused and closed
    expect(s(['closed', 'paused', 'active'])).toMatchObject({ status: 'active', closed: 1, total: 3, percent: 33 });
    // Rule 4: paused with no active, even beside closed/open
    expect(s(['closed', 'paused', 'paused'])).toMatchObject({ status: 'paused', closed: 1, total: 3, percent: 33 });
    expect(s(['paused', 'open'])).toMatchObject({ status: 'paused', closed: 0, total: 2, percent: 0 });
    // Rule 5: closed + open only is active
    expect(s(['closed', 'open', 'open'])).toMatchObject({ status: 'active', closed: 1, total: 3, percent: 33 });
    // Rule 6: all open
    expect(s(['open', 'open'])).toMatchObject({ status: 'open', closed: 0, total: 2, percent: 0 });
    // Only closed atomics give 100%; any open/active/paused keeps it below
    for (const statuses of [
      ['closed', 'open'],
      ['closed', 'active'],
      ['closed', 'paused'],
    ] as AtomicStatus[][]) {
      const sum = s(statuses);
      expect(sum.percent).toBe(50);
      expect(sum.status).not.toBe('closed');
    }
  });

  it('T13 priority sequence keeps closed share at 1/3', () => {
    // Closed + paused + active → active
    const step1 = summarize([{ status: 'closed' }, { status: 'paused' }, { status: 'active' }]);
    expect(step1).toEqual({ status: 'active', closed: 1, total: 3, percent: 33 });
    // Third child becomes paused → paused
    const step2 = summarize([{ status: 'closed' }, { status: 'paused' }, { status: 'paused' }]);
    expect(step2).toEqual({ status: 'paused', closed: 1, total: 3, percent: 33 });
    // Both paused children become open → active again
    const step3 = summarize([{ status: 'closed' }, { status: 'open' }, { status: 'open' }]);
    expect(step3).toEqual({ status: 'active', closed: 1, total: 3, percent: 33 });
    // 1/3 share is unchanged on all three steps
    expect([step1.closed, step1.total]).toEqual([1, 3]);
    expect([step2.closed, step2.total]).toEqual([1, 3]);
    expect([step3.closed, step3.total]).toEqual([1, 3]);
  });

  it('T13 parent summary recalculates on child insert, trash and removal', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const c126 = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!;
    const c127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const c128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    expect(parentSummary(ws0, parent.id)).toEqual({ status: 'active', closed: 0, total: 3, percent: 0 });

    // Status changes recalc automatically from workspace children (outside trash)
    const ws = cloneWs(ws0);
    ws.atomics = ws.atomics.map((a) => (a.taskId === c126.id ? { ...a, status: 'closed' as const } : a));
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 1, total: 3, percent: 33 });
    ws.atomics = ws.atomics.map((a) => (a.taskId === c127.id ? { ...a, status: 'closed' as const } : a));
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });

    // Inserting an open child changes total and progress
    ws.tasks.push({
      id: 'child-new',
      kind: 'atomic',
      parentId: parent.id,
      title: 'Новая подзадача',
      description: null,
      jiraKey: null,
      position: 99,
      createdAt: '2026-12-09T10:00:00.000Z',
      trashGroupId: null,
    });
    ws.atomics.push({ taskId: 'child-new', workTypeId: null, status: 'open', firstStartedOn: null, firstPlan: null, latestCycleId: null });
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 4, percent: 50 });

    // Trashing the open child recalculates to closed 100%
    ws.tasks = ws.tasks.map((t) => (t.id === c128.id ? { ...t, trashGroupId: 'trash-1' } : t));
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });
    ws.tasks = ws.tasks.map((t) => (t.id === 'child-new' ? { ...t, trashGroupId: 'trash-1' } : t));
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'closed', closed: 2, total: 2, percent: 100 });

    // Removing a child completely also recalculates
    ws.tasks = ws.tasks.filter((t) => t.id !== c126.id && t.id !== 'child-new');
    ws.atomics = ws.atomics.filter((a) => a.taskId !== c126.id && a.taskId !== 'child-new');
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'closed', closed: 1, total: 1, percent: 100 });
  });
});

describe('T13 status transitions, first start and pause history', () => {
  it('T13 transition fixes first start once, records pause comment and closes unplanned work', () => {
    const state = makeState({ periods: [], employeeId: 'emp-1' });
    const active = transition(state, 'active', ctx({ today: '2026-12-09' }));
    expect(active.atomic.status).toBe('active');
    expect(active.atomic.firstStartedOn).toBe('2026-12-09');
    expect(active.changes).toHaveLength(1);
    expect(active.changes[0]).toMatchObject({ entityKind: 'atomic', entityId: 't1', type: 'status_changed', before: { status: 'open' }, after: { status: 'active' } });

    const pausedState: TransitionState = { ...state, atomic: active.atomic };
    const paused = transition(pausedState, 'paused', ctx({ today: '2026-12-10' }), { comment: 'Ждём доступы' });
    expect(paused.atomic.status).toBe('paused');
    expect(paused.atomic.firstStartedOn).toBe('2026-12-09'); // first start is fixed once
    const pauseChange = paused.changes.find((c) => c.entityKind === 'atomic')!;
    expect(pauseChange).toMatchObject({ type: 'status_changed', before: { status: 'active' }, after: { status: 'paused' }, comment: 'Ждём доступы' });
    // Pause keeps the plan intact (unplanned cycle stays with its assignee)
    expect(paused.cycle.periods).toEqual([]);
    expect(paused.cycle.employeeId).toBe('emp-1');

    const resumed = transition({ ...state, atomic: paused.atomic }, 'active', ctx({ today: '2026-12-11' }));
    expect(resumed.atomic.firstStartedOn).toBe('2026-12-09');
    expect(resumed.changes[0]).toMatchObject({ before: { status: 'paused' }, after: { status: 'active' } });

    const closed = transition({ ...state, atomic: resumed.atomic }, 'closed', ctx({ today: '2026-12-12' }));
    expect(closed.atomic.status).toBe('closed');
    expect(closed.atomic.firstStartedOn).toBe('2026-12-09');
    expect(closed.cycle.closedOn).toBe('2026-12-12');
    expect(closed.cycle.frozenAllocation).toBeNull();
    // Assignment, dates and estimate are preserved on close
    expect(closed.cycle.employeeId).toBe('emp-1');
    expect(closed.cycle.estimateMin).toBe(480);
    expect(closed.cycle.periods).toEqual([]);
  });

  it('T13 closing without ever starting keeps firstStartedOn null', () => {
    const state = makeState({ periods: [] });
    const closed = transition(state, 'closed', ctx());
    expect(closed.atomic.status).toBe('closed');
    expect(closed.atomic.firstStartedOn).toBeNull();
    expect(closed.cycle.closedOn).toBe('2026-12-09');
  });

  it('T13 rejects invalid transitions and composite status changes', () => {
    const state = makeState({ periods: [] });
    expect(() => transition(state, 'open', ctx())).toThrow(CycleTransitionError);
    const closedState: TransitionState = { ...state, atomic: { ...state.atomic, status: 'closed' } };
    expect(() => transition(closedState, 'closed', ctx())).toThrow(CycleTransitionError);
    const composite: TransitionState = { ...state, task: { ...state.task, kind: 'composite' } };
    expect(() => transition(composite, 'active', ctx())).toThrow(/составной/i);
  });

  it('T13 planned closing requires a real allocation provider and freezes allocation with it', () => {
    const periods = [{ id: 'p1', start: '2026-12-07', end: '2026-12-09', workDays: 3, gapBefore: 0 }];
    const state = makeState({ periods, employeeId: 'emp-1' });
    const cal = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };

    // No provider: closing a planned task is rejected, no temporary stub is allowed
    let noProviderError: unknown = null;
    try {
      transition({ ...state, task: { ...state.task } }, 'closed', ctx(), { calendar: cal });
    } catch (e) {
      noProviderError = e;
    }
    expect(noProviderError).toBeInstanceOf(CycleTransitionError);
    expect((noProviderError as CycleTransitionError).code).toBe('ALLOCATION_PROVIDER_REQUIRED');

    const result = transition(state, 'closed', ctx({ today: '2026-12-09' }), {
      calendar: cal,
      standardDayMinutes: 480,
      allocationProvider: allocate,
    });
    const expected = allocate(state.cycles[0], cal, 480);
    expect(expected.days).toHaveLength(3);
    expect(result.cycle.frozenAllocation).toEqual(expected.days);
    expect(result.cycle.closedOn).toBe('2026-12-09');
    // Snapshot preserves current assignment, dates and estimate
    expect(result.cycle.employeeId).toBe('emp-1');
    expect(result.cycle.periods).toEqual(periods);
    expect(result.cycle.estimateMin).toBe(480);
    expect(result.atomic.status).toBe('closed');
    expect(result.atomic.firstPlan).toEqual(periods);
    const frozenWrites = result.writes.filter((w) => w.entity === 'frozen_day');
    expect(frozenWrites).toHaveLength(3);
    expect(frozenWrites[0].data).toMatchObject({ cycleId: 'c1', day: '2026-12-07', minutes: 480, overflowMin: 0 });
  });
});

describe('T13 reopen, history and demo TT-127 return', () => {
  it('T13 reopening starts an empty cycle with the same taskId and preserves the first plan', () => {
    const state = makeState({
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
      employeeId: 'emp-1',
    });
    const cal = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };
    const firstClose = transition(state, 'closed', ctx({ today: '2026-12-09' }), {
      calendar: cal,
      standardDayMinutes: 480,
      allocationProvider: allocate,
    });
    const closedState: TransitionState = { ...state, atomic: firstClose.atomic, cycles: [firstClose.cycle] };
    const reopened = transition(closedState, 'open', ctx({ today: '2026-12-10', operationId: 'op-reopen', newIds: ['c2'] }));
    expect(reopened.atomic.status).toBe('open');
    expect(reopened.atomic.latestCycleId).toBe('c2');
    expect(reopened.atomic.firstPlan).toEqual(state.atomic.firstPlan); // first plan preserved
    expect(reopened.atomic.firstStartedOn).toBeNull();
    const newCycle = reopened.newCycle!;
    expect(newCycle).toMatchObject({
      id: 'c2',
      taskId: 't1',
      sequence: 2,
      employeeId: null,
      estimateMin: null,
      requestedDays: null,
      periods: [],
      openedOn: '2026-12-10',
      closedOn: null,
      frozenAllocation: null,
    });
    // Previous closed cycle is kept as a snapshot and not modified; current cycle is the new one
    expect(reopened.cycle.id).toBe('c2');
    expect(reopened.previousCycle!.id).toBe('c1');
    expect(reopened.previousCycle!.closedOn).toBe('2026-12-09');
    expect(reopened.previousCycle!.frozenAllocation).toEqual(firstClose.cycle.frozenAllocation);
    // History: reopen is a closed → open transition plus creation of a new cycle
    const atomicChange = reopened.changes.find((c) => c.entityKind === 'atomic')!;
    expect(atomicChange).toMatchObject({ type: 'status_changed', before: { status: 'closed' }, after: { status: 'open' } });
    const cycleChange = reopened.changes.find((c) => c.entityKind === 'cycle')!;
    expect(cycleChange).toMatchObject({ type: 'created', entityId: 'c2' });
    // Only a new cycle is added, no second task/atomic instance is created
    expect(reopened.writes.map((w) => w.entity)).toEqual(['atomic', 'cycle']);
  });

  it('T13 TT-127 return changes progress 2/3 → 1/3, two closes, one reopen, no second instance', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const c126 = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!;
    const c127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const initialFirstPlan = cloneWs(ws0.atomics.find((a) => a.taskId === c127.id)!.firstPlan);
    const initialStartedOn = ws0.atomics.find((a) => a.taskId === c127.id)!.firstStartedOn;
    const initialTasks = ws0.tasks.length;
    const initialAtomics = ws0.atomics.length;

    let ws = ws0;
    // Close TT-126 and TT-127 → 2 of 3 closed
    ws = applyCommand(ws, { type: 'changeStatus', taskId: c126.id, to: 'closed' }, ctx({ operationId: 'op-close-126', today: '2026-12-09' })).ws;
    const close127 = applyCommand(ws, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx({ operationId: 'op-close-127', today: '2026-12-09' }));
    ws = close127.ws;
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });
    const closedCycle = ws.cycles.find((c) => c.id === ws.atomics.find((a) => a.taskId === c127.id)!.latestCycleId)!;
    expect(closedCycle.closedOn).toBe('2026-12-09');
    expect(closedCycle.frozenAllocation).not.toBeNull();
    expect(closedCycle.frozenAllocation!.length).toBeGreaterThan(0);
    expect(ws.frozenDays.filter((f) => f.cycleId === closedCycle.id).length).toBe(closedCycle.frozenAllocation!.length);

    // Return TT-127 to work → 1 of 3 closed, parent "В работе"
    const reopen127 = applyCommand(
      ws,
      { type: 'changeStatus', taskId: c127.id, to: 'open' },
      ctx({ operationId: 'op-reopen-127', today: '2026-12-10', newIds: ['cycle-tt127-2'] }),
    );
    ws = reopen127.ws;
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 1, total: 3, percent: 33 });
    // No second TT-127 instance
    expect(ws.tasks.filter((t) => t.jiraKey === 'TT-127')).toHaveLength(1);
    expect(ws.tasks).toHaveLength(initialTasks);
    expect(ws.atomics).toHaveLength(initialAtomics);
    expect(parentSummary(ws, parent.id).total).toBe(3);
    const atomic127 = ws.atomics.find((a) => a.taskId === c127.id)!;
    expect(atomic127.status).toBe('open');
    expect(atomic127.firstStartedOn).toBe(initialStartedOn);
    expect(atomic127.firstPlan).toEqual(initialFirstPlan);
    expect(atomic127.latestCycleId).toBe('cycle-tt127-2');
    const cycles127 = ws.cycles.filter((c) => c.taskId === c127.id).sort((a, b) => a.sequence - b.sequence);
    expect(cycles127).toHaveLength(2);
    expect(cycles127[0]).toMatchObject({ id: closedCycle.id, sequence: 1, closedOn: '2026-12-09', employeeId: closedCycle.employeeId, estimateMin: closedCycle.estimateMin });
    expect(cycles127[0].periods).toEqual(closedCycle.periods);
    expect(cycles127[0].frozenAllocation).toEqual(closedCycle.frozenAllocation);
    expect(cycles127[1]).toMatchObject({
      id: 'cycle-tt127-2',
      sequence: 2,
      employeeId: null,
      estimateMin: null,
      requestedDays: null,
      periods: [],
      openedOn: '2026-12-10',
      closedOn: null,
      frozenAllocation: null,
    });

    // Reopened work can get a new period for rework (without copying old hours)
    const siderov = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    ws = applyCommand(
      ws,
      { type: 'placeCycle', taskId: c127.id, employeeId: siderov.id, start: '2026-12-11' },
      ctx({ operationId: 'op-place-rework', today: '2026-12-10' }),
    ).ws;
    const reworkCycle = ws.cycles.find((c) => c.id === 'cycle-tt127-2')!;
    expect(reworkCycle.periods).toHaveLength(1);
    expect(reworkCycle.estimateMin).toBeNull(); // old hours are not copied

    // Close TT-127 again → two closes and one return in history, first plan still intact
    const closeAgain = applyCommand(ws, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx({ operationId: 'op-close-127-2', today: '2026-12-12' }));
    ws = closeAgain.ws;
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });
    const finalAtomic = ws.atomics.find((a) => a.taskId === c127.id)!;
    expect(finalAtomic.firstPlan).toEqual(initialFirstPlan);
    const finalCycles = ws.cycles.filter((c) => c.taskId === c127.id).sort((a, b) => a.sequence - b.sequence);
    expect(finalCycles).toHaveLength(2);
    expect(finalCycles[0].closedOn).toBe('2026-12-09');
    expect(finalCycles[1].closedOn).toBe('2026-12-12');
    expect(finalCycles[1].frozenAllocation).not.toBeNull();
    expect(finalCycles[1].frozenAllocation!.every((d) => d.estimatedByDuration)).toBe(true);
    expect(finalCycles[0].frozenAllocation).toEqual(closedCycle.frozenAllocation);
    expect(finalAtomic.latestCycleId).toBe('cycle-tt127-2');

    // Changes history: two closures and one return, all on the same atomic taskId
    const allChanges = [...close127.changes, ...reopen127.changes, ...closeAgain.changes];
    const atomicStatus = allChanges.filter((c) => c.entityKind === 'atomic' && c.type === 'status_changed');
    const closes = atomicStatus.filter((c) => (c.after as { status: string }).status === 'closed');
    const returns = atomicStatus.filter((c) => (c.before as { status: string }).status === 'closed');
    expect(closes).toHaveLength(2);
    expect(returns).toHaveLength(1);
    expect(allChanges.filter((c) => c.entityKind === 'cycle' && c.type === 'created')).toHaveLength(1);
  });

  it('T13 composite status cannot be changed manually and reopen assigns a new cycle via commands', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const res = decide(ws0, { type: 'changeStatus', taskId: parent.id, to: 'closed' }, ctx());
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe('VALIDATION_ERROR');
      expect(res.error.message).toMatch(/составной/i);
    }

    // Planned close through commands uses the real allocation function (no stub)
    const c127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const decided = decide(ws0, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx());
    expect(decided.ok).toBe(true);
    if (decided.ok) {
      const cycle = ws0.cycles.find((c) => c.id === ws0.atomics.find((a) => a.taskId === c127.id)!.latestCycleId)!;
      const expected = allocate(cycle, effectiveCalendar(ws0), ws0.settings.standardWorkdayMinutes);
      const write = decided.value.writes.find((w) => w.entity === 'cycle')!;
      expect(write.data?.frozenAllocation).toEqual(expected.days);
      expect(decided.value.writes.filter((w) => w.entity === 'frozen_day')).toHaveLength(expected.days.length);
    }
  });
});
