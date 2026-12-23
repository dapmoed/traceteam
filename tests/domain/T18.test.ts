import { describe, expect, it } from 'vitest';
import { periodBounds, scheduleWarnings, validateEdge } from '../../src/domain/dependencies';
import { makeDemo } from '../../src/dev/demo';
import { createFakeAdapter } from '../../src/dev/fakeAdapter';
import { WorkspaceStore } from '../../src/application/store';
import type {
  Atomic,
  Composite,
  Cycle,
  Dependency,
  Period,
  Task,
  Workspace,
} from '../../src/domain/model';

function dep(predecessorId: string, successorId: string): Dependency {
  return { id: `${predecessorId}->${successorId}`, predecessorId, successorId };
}

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    kind: 'atomic',
    parentId: null,
    title: `Задача ${id}`,
    description: null,
    jiraKey: null,
    position: 0,
    createdAt: '2026-12-01T00:00:00Z',
    trashGroupId: null,
    ...over,
  };
}

function atomic(taskId: string, latestCycleId: string, over: Partial<Atomic> = {}): Atomic {
  return {
    taskId,
    workTypeId: null,
    status: 'active',
    firstStartedOn: '2026-12-07',
    firstPlan: null,
    latestCycleId,
    ...over,
  };
}

function period(id: string, start: string, end: string, workDays = 1, gapBefore = 0): Period {
  return { id, start, end, workDays, gapBefore };
}

function cycle(id: string, taskId: string, periods: Period[], over: Partial<Cycle> = {}): Cycle {
  return {
    id,
    taskId,
    sequence: 1,
    employeeId: 'emp-1',
    estimateMin: 480,
    requestedDays: null,
    periods,
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
    ...over,
  };
}

interface WsSpec {
  tasks: Task[];
  atomics?: Atomic[];
  cycles?: Cycle[];
  composites?: Composite[];
  dependencies?: Dependency[];
}

function wsWith(spec: WsSpec): Workspace {
  const base = makeDemo(42, '2026-12-09');
  return {
    ...base,
    tasks: spec.tasks,
    atomics: spec.atomics ?? [],
    composites: spec.composites ?? [],
    cycles: spec.cycles ?? [],
    dependencies: spec.dependencies ?? [],
    baselinePeriods: [],
    frozenDays: [],
    notes: [],
    events: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
  };
}

function pairWs(predPeriods: Period[], succPeriods: Period[], over: { predTrash?: string | null; succTrash?: string | null } = {}): Workspace {
  return wsWith({
    tasks: [
      task('A', { jiraKey: 'TT-1', trashGroupId: over.predTrash ?? null }),
      task('B', { jiraKey: 'TT-2', trashGroupId: over.succTrash ?? null }),
    ],
    atomics: [atomic('A', 'cA'), atomic('B', 'cB')],
    cycles: [cycle('cA', 'A', predPeriods), cycle('cB', 'B', succPeriods)],
    dependencies: [dep('A', 'B')],
  });
}

describe('T18 dependency edge validation', () => {
  it('T18 chain A→B→C rejects C→A and A→A and does not duplicate edges', () => {
    const edges = [dep('A', 'B'), dep('B', 'C')];
    // valid new edge in a DAG
    expect(validateEdge({ edges }, dep('A', 'C'))).toEqual([]);
    expect(validateEdge(edges, dep('B', 'A'))).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'CYCLE' })]));

    const cycleIssue = validateEdge({ edges }, dep('C', 'A'));
    expect(cycleIssue).toHaveLength(1);
    expect(cycleIssue[0].code).toBe('CYCLE');
    expect(cycleIssue[0].message).toMatch(/цикл/i);

    const selfIssue = validateEdge({ edges }, dep('A', 'A'));
    expect(selfIssue).toHaveLength(1);
    expect(selfIssue[0].code).toBe('SELF_EDGE');
    expect(selfIssue[0].message).toBe('Задача не может зависеть от самой себя');

    const duplicateIssue = validateEdge({ edges }, dep('A', 'B'));
    expect(duplicateIssue).toHaveLength(1);
    expect(duplicateIssue[0].code).toBe('DUPLICATE_EDGE');
    expect(duplicateIssue[0].message).toBe('Такая связь уже существует');

    // longer chain closes into a cycle too
    const longChain = [dep('A', 'B'), dep('B', 'C'), dep('C', 'D')];
    expect(validateEdge({ edges: longChain }, dep('D', 'A'))[0].code).toBe('CYCLE');
    expect(validateEdge({ edges: longChain }, dep('D', 'B'))[0].code).toBe('CYCLE');
    expect(validateEdge({ edges: longChain }, dep('A', 'D'))).toEqual([]);
  });

  it('T18 several predecessors from different parents are allowed', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const child = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!; // parent TT-125
    const standalone = ws0.tasks.find((t) => t.jiraKey === 'TT-130')!; // no parent
    const target = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    expect(child.parentId).not.toBeNull();
    expect(standalone.parentId).toBeNull();

    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const r1 = await store.dispatch({ type: 'addDependency', predecessorId: child.id, successorId: target.id });
    expect(r1.ok).toBe(true);
    const r2 = await store.dispatch({ type: 'addDependency', predecessorId: standalone.id, successorId: target.id });
    expect(r2.ok).toBe(true);
    const ws = store.getWorkspace();
    const incoming = ws.dependencies.filter((d) => d.successorId === target.id);
    expect(incoming).toHaveLength(3);
    expect(new Set(incoming.map((d) => d.predecessorId))).toEqual(new Set([child.id, standalone.id, ws.tasks.find((t) => t.jiraKey === 'TT-127')!.id]));
    // the same predecessors added to another task are still valid (no duplicate/cycle)
    expect(validateEdge(ws.dependencies, { predecessorId: child.id, successorId: standalone.id })).toEqual([]);
    // adding the same edge again is rejected as duplicate
    const dup = await store.dispatch({ type: 'addDependency', predecessorId: child.id, successorId: target.id });
    expect(dup.ok).toBe(false);
    if (!dup.ok) expect(dup.error.message).toBe('Такая связь уже существует');
  });
});

describe('T18 FS warnings and parent deadline risk', () => {
  it('T18 successor starting on the same day warns, next working day is clean', async () => {
    const sameDay = pairWs([period('pA', '2026-12-07', '2026-12-07')], [period('pB', '2026-12-07', '2026-12-07')]);
    const before = JSON.stringify(sameDay.cycles);
    const warningsPred = scheduleWarnings(sameDay, 'A');
    expect(warningsPred).toHaveLength(1);
    expect(warningsPred[0].code).toBe('FS_VIOLATION');
    expect(warningsPred[0].taskId).toBe('A');
    expect(warningsPred[0].day).toBe('2026-12-07');
    expect(warningsPred[0].message).toContain('2026-12-07');
    expect(warningsPred[0].message).toContain('TT-1');
    // the warning is visible from both ends of the edge, schedule is never modified
    const warningsSucc = scheduleWarnings(sameDay, 'B');
    expect(warningsSucc).toHaveLength(1);
    expect(warningsSucc[0].code).toBe('FS_VIOLATION');
    expect(JSON.stringify(sameDay.cycles)).toBe(before);

    // next available working day (Tuesday 8 Dec) gives no warning
    const nextDay = pairWs([period('pA', '2026-12-07', '2026-12-07')], [period('pB', '2026-12-08', '2026-12-08')]);
    expect(scheduleWarnings(nextDay, 'A')).toEqual([]);
    expect(scheduleWarnings(nextDay, 'B')).toEqual([]);

    // moving the successor onto the predecessor day still saves and shows the warning
    const adapter = createFakeAdapter(nextDay);
    const store = new WorkspaceStore(adapter, nextDay);
    const moved = await store.dispatch({
      type: 'moveCycle',
      taskId: 'B',
      grabbedDay: '2026-12-08',
      targetDay: '2026-12-07',
      targetEmployeeId: null,
    });
    expect(moved.ok).toBe(true);
    const ws = store.getWorkspace();
    const bCycle = ws.cycles.find((c) => c.taskId === 'B')!;
    expect(bCycle.periods[0].start).toBe('2026-12-07');
    // the conflicting plan is kept, only a warning is reported
    expect(scheduleWarnings(ws, 'B')).toHaveLength(1);
    expect(scheduleWarnings(ws, 'B')[0].code).toBe('FS_VIOLATION');
    expect(ws.cycles.find((c) => c.taskId === 'B')!.periods[0].start).toBe('2026-12-07');
  });

  it('T18 warnings compare the last end of predecessor with the first start of successor', () => {
    // predecessor ends on 10 Dec (last period), successor starts on 10 Dec → warning
    const conflict = pairWs(
      [period('pA1', '2026-12-07', '2026-12-07'), period('pA2', '2026-12-10', '2026-12-10', 1, 2)],
      [period('pB1', '2026-12-10', '2026-12-11', 2), period('pB2', '2026-12-15', '2026-12-15', 1, 2)],
    );
    expect(periodBounds(conflict.cycles.find((c) => c.taskId === 'A')!)).toEqual({
      firstStart: '2026-12-07',
      lastEnd: '2026-12-10',
    });
    expect(periodBounds(conflict.cycles.find((c) => c.taskId === 'B')!)).toEqual({
      firstStart: '2026-12-10',
      lastEnd: '2026-12-15',
    });
    const warnings = scheduleWarnings(conflict, 'B');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe('FS_VIOLATION');
    expect(warnings[0].day).toBe('2026-12-10');

    // first start of successor is 11 Dec → last end 10 Dec is earlier → no warning
    const clean = pairWs(
      [period('pA1', '2026-12-07', '2026-12-07'), period('pA2', '2026-12-10', '2026-12-10', 1, 2)],
      [period('pB1', '2026-12-11', '2026-12-14', 2), period('pB2', '2026-12-15', '2026-12-15', 1, 0)],
    );
    expect(scheduleWarnings(clean, 'B')).toEqual([]);
  });

  it('T18 empty or partial plan marks FS deadlines as undefined', () => {
    const noSuccPlan = pairWs([period('pA', '2026-12-07', '2026-12-07')], []);
    const warningsSucc = scheduleWarnings(noSuccPlan, 'B');
    expect(warningsSucc).toHaveLength(1);
    expect(warningsSucc[0].code).toBe('FS_UNDEFINED');
    expect(warningsSucc[0].message).toContain('Нет плана');
    expect(warningsSucc[0].message).toContain('TT-2');
    expect(scheduleWarnings(noSuccPlan, 'A')[0].code).toBe('FS_UNDEFINED');

    const noPredPlan = pairWs([], [period('pB', '2026-12-07', '2026-12-07')]);
    const warningsPred = scheduleWarnings(noPredPlan, 'B');
    expect(warningsPred).toHaveLength(1);
    expect(warningsPred[0].code).toBe('FS_UNDEFINED');
    expect(warningsPred[0].message).toContain('Нет плана');
    expect(warningsPred[0].message).toContain('TT-1');

    const bothEmpty = pairWs([], []);
    const both = scheduleWarnings(bothEmpty, 'A');
    expect(both).toHaveLength(1);
    expect(both[0].code).toBe('FS_UNDEFINED');
    expect(both[0].message).toContain('Нет плана');

    // a task in the trash does not participate in FS calculations
    const trashed = pairWs([period('pA', '2026-12-07', '2026-12-07')], [period('pB', '2026-12-07', '2026-12-07')], {
      predTrash: 'trash-1',
    });
    expect(scheduleWarnings(trashed, 'A')).toEqual([]);
    expect(scheduleWarnings(trashed, 'B')).toEqual([]);
  });

  it('T18 parent plan end beyond Agreed deadline gives a separate deadline risk warning', () => {
    const comp = (deadline: string, over: Partial<Composite> = {}): Composite => ({
      taskId: 'P',
      leadAnalystId: 'emp-1',
      initialDeadline: '2026-12-11',
      deadline,
      closedOn: null,
      correctedClosedOn: null,
      deadlineAtClose: null,
      ...over,
    });
    const parentWs = (deadline: string, over: Partial<Composite> = {}): Workspace =>
      wsWith({
        tasks: [
          task('P', { kind: 'composite', title: 'Родитель' }),
          task('C1', { parentId: 'P' }),
          task('C2', { parentId: 'P' }),
        ],
        atomics: [atomic('C1', 'cC1'), atomic('C2', 'cC2')],
        cycles: [
          cycle('cC1', 'C1', [period('pC1', '2026-12-07', '2026-12-10', 4)]),
          cycle('cC2', 'C2', [period('pC2', '2026-12-11', '2026-12-12', 2)]),
        ],
        composites: [comp(deadline, over)],
      });

    const risky = scheduleWarnings(parentWs('2026-12-11'), 'P');
    expect(risky).toHaveLength(1);
    expect(risky[0].code).toBe('DEADLINE_RISK');
    expect(risky[0].taskId).toBe('P');
    expect(risky[0].day).toBe('2026-12-12');
    expect(risky[0].message).toContain('2026-12-11');
    expect(risky[0].message).toContain('Agreed deadline');
    expect(risky[0].code).not.toBe('FS_VIOLATION');

    // plan end equal to the deadline is on time
    expect(scheduleWarnings(parentWs('2026-12-12'), 'P')).toEqual([]);
    // closed parent has a fact date instead of a plan risk
    expect(scheduleWarnings(parentWs('2026-12-11', { closedOn: '2026-12-12' }), 'P')).toEqual([]);
  });

  it('T18 empty or partial parent plan marks the deadline as undefined', () => {
    const closedParent = wsWith({
      tasks: [task('P', { kind: 'composite', title: 'Пустой родитель' })],
      composites: [
        {
          taskId: 'P',
          leadAnalystId: null,
          initialDeadline: '2026-12-11',
          deadline: '2026-12-11',
          closedOn: null,
          correctedClosedOn: null,
          deadlineAtClose: null,
        },
      ],
    });
    const empty = scheduleWarnings(closedParent, 'P');
    expect(empty).toHaveLength(1);
    expect(empty[0].code).toBe('PARENT_PLAN_UNDEFINED');
    expect(empty[0].message).toContain('Нет плана');

    const partial = wsWith({
      tasks: [
        task('P', { kind: 'composite', title: 'Родитель' }),
        task('C1', { parentId: 'P' }),
        task('C2', { parentId: 'P', jiraKey: 'TT-C2' }),
      ],
      atomics: [atomic('C1', 'cC1'), atomic('C2', 'cC2')],
      cycles: [
        // known child would exceed the deadline, but the second child has no plan
        cycle('cC1', 'C1', [period('pC1', '2026-12-07', '2026-12-20', 10)]),
        cycle('cC2', 'C2', []),
      ],
      composites: [
        {
          taskId: 'P',
          leadAnalystId: null,
          initialDeadline: '2026-12-11',
          deadline: '2026-12-11',
          closedOn: null,
          correctedClosedOn: null,
          deadlineAtClose: null,
        },
      ],
    });
    const warnings = scheduleWarnings(partial, 'P');
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe('PARENT_PLAN_UNDEFINED');
    expect(warnings[0].message).toContain('Нет плана');
    expect(warnings[0].message).toContain('TT-C2');
    expect(warnings.some((w) => w.code === 'DEADLINE_RISK')).toBe(false);
  });

  it('T18 demo data: clean link has no warnings, links without a plan are marked', () => {
    const ws = makeDemo(42, '2026-12-09');
    const byKey = (key: string) => ws.tasks.find((t) => t.jiraKey === key)!;
    // TT-126 → TT-127: last end 02.12 < first start 09.12
    expect(scheduleWarnings(ws, byKey('TT-126').id)).toEqual([]);
    // TT-127 → TT-128: TT-128 has no plan
    const t127 = scheduleWarnings(ws, byKey('TT-127').id);
    expect(t127).toHaveLength(1);
    expect(t127[0].code).toBe('FS_UNDEFINED');
    expect(t127[0].message).toContain('Нет плана');
    const t128 = scheduleWarnings(ws, byKey('TT-128').id);
    expect(t128).toHaveLength(1);
    expect(t128[0].code).toBe('FS_UNDEFINED');
    // parent TT-125 has a partial plan (TT-128 without dates)
    const parent = scheduleWarnings(ws, byKey('TT-125').id);
    expect(parent).toHaveLength(1);
    expect(parent[0].code).toBe('PARENT_PLAN_UNDEFINED');
    expect(parent[0].message).toContain('TT-128');
  });
});

describe('T18 dependency commands keep the graph consistent', () => {
  it('T18 adding a cycle is rejected and leaves the graph untouched', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const byKey = (key: string) => ws0.tasks.find((t) => t.jiraKey === key)!;
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const before = JSON.stringify(ws0.dependencies);

    const cycleRes = await store.dispatch({
      type: 'addDependency',
      predecessorId: byKey('TT-128').id,
      successorId: byKey('TT-126').id,
    });
    expect(cycleRes.ok).toBe(false);
    if (!cycleRes.ok) {
      expect(cycleRes.error.message).toBe('Связь создаёт циклическую зависимость');
    }
    expect(JSON.stringify(store.getWorkspace().dependencies)).toBe(before);
    expect(adapter.calls).toHaveLength(0);

    const dupRes = await store.dispatch({
      type: 'addDependency',
      predecessorId: byKey('TT-126').id,
      successorId: byKey('TT-127').id,
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.error.message).toBe('Такая связь уже существует');
    expect(JSON.stringify(store.getWorkspace().dependencies)).toBe(before);

    const selfRes = await store.dispatch({
      type: 'addDependency',
      predecessorId: byKey('TT-126').id,
      successorId: byKey('TT-126').id,
    });
    expect(selfRes.ok).toBe(false);
    if (!selfRes.ok) expect(selfRes.error.message).toBe('Задача не может зависеть от самой себя');

    const compositePred = await store.dispatch({
      type: 'addDependency',
      predecessorId: byKey('TT-125').id,
      successorId: byKey('TT-130').id,
    });
    expect(compositePred.ok).toBe(false);
    if (!compositePred.ok) expect(compositePred.error.message).toBe('Предшественник должен быть атомарной задачей');
    expect(JSON.stringify(store.getWorkspace().dependencies)).toBe(before);
    expect(adapter.calls).toHaveLength(0);
  });

  it('T18 valid edge is added once and warnings update after a planned conflict', async () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const byKey = (key: string) => ws0.tasks.find((t) => t.jiraKey === key)!;
    const adapter = createFakeAdapter(ws0);
    const store = new WorkspaceStore(adapter, ws0);
    const added = await store.dispatch({
      type: 'addDependency',
      predecessorId: byKey('TT-130').id,
      successorId: byKey('TT-128').id,
    });
    expect(added.ok).toBe(true);
    const ws = store.getWorkspace();
    expect(ws.dependencies.filter((d) => d.successorId === byKey('TT-128').id)).toHaveLength(2);
    // both links end at a task without a plan → two undefined FS warnings
    const warnings = scheduleWarnings(ws, byKey('TT-128').id);
    expect(warnings.filter((w) => w.code === 'FS_UNDEFINED')).toHaveLength(2);
  });
});
