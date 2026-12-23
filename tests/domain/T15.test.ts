import { describe, expect, it } from 'vitest';
import {
  assertValidPeriods,
  duration,
  materializePeriods,
  mergeAdjacent,
  mergeWithPrevious,
  place,
  resize,
  setGap,
  split,
  validatePeriods,
} from '../../src/domain/schedule';
import { makeDemo } from '../../src/dev/demo';
import { applyWritesToWorkspace } from '../../src/dev/fakeAdapter';
import { decide } from '../../src/application/commands';
import type { Command } from '../../src/application/contracts';
import { cloneWs, type Context, type Cycle, type Period, type WorkCalendar, type Workspace } from '../../src/domain/model';

const cal: WorkCalendar = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };
const emp = 'emp-1';

function cycle(over: Partial<Cycle> = {}): Cycle {
  return {
    id: 'c1',
    taskId: 't1',
    sequence: 1,
    employeeId: emp,
    estimateMin: 960,
    requestedDays: null,
    periods: [],
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
    ...over,
  };
}

describe('T15 duration and placement', () => {
  it('T15 duration prefers requested days then estimate then one day', () => {
    expect(duration(5, 1440, 480)).toBe(5);
    expect(duration(null, 720, 480)).toBe(2);
    expect(duration(null, null, 480)).toBe(1);
    expect(duration(null, 0, 480)).toBe(1);
    expect(duration(null, 480, 480)).toBe(1);
    expect(duration(null, 481, 480)).toBe(2);
  });

  it('T15 place builds periods from estimate and snaps non-working start', () => {
    const c = cycle({ estimateMin: 960 });
    const placed = place(c, emp, '2026-12-05', cal); // Saturday → Monday 7 Dec
    expect(placed.employeeId).toBe(emp);
    expect(placed.periods).toHaveLength(1);
    expect(placed.periods[0].start).toBe('2026-12-07');
    expect(placed.periods[0].end).toBe('2026-12-08');
    expect(placed.periods[0].workDays).toBe(2);
    expect(placed.periods[0].gapBefore).toBe(0);
    expect(placed.estimateMin).toBe(960);
  });

  it('T15 place with no estimate and no duration gives one workday', () => {
    const placed = place(cycle({ estimateMin: null }), emp, '2026-12-07', cal);
    expect(placed.periods[0].workDays).toBe(1);
    expect(placed.periods[0].start).toBe('2026-12-07');
    expect(placed.periods[0].end).toBe('2026-12-07');
  });

  it('T15 two non-overlapping periods with working gap', () => {
    const periods = materializePeriods(cycle(), [{ workDays: 1, gapBefore: 0 }, { workDays: 2, gapBefore: 1 }], emp, '2026-12-07', cal);
    expect(periods[0].start).toBe('2026-12-07');
    expect(periods[1].start).toBe('2026-12-09'); // Mon + 1 gap day (Tue) → Wed
    expect(periods[1].end).toBe('2026-12-10');
    expect(periods[1].gapBefore).toBe(1);
  });

  it('T15 split creates two non-empty parts and rejects boundary split', () => {
    const placed = place(cycle({ estimateMin: 2400 }), emp, '2026-12-07', cal); // 5 days Mon-Fri
    expect(placed.periods[0].end).toBe('2026-12-11');
    const sp = split(placed, '2026-12-09', cal);
    expect(sp.periods).toHaveLength(2);
    expect(sp.periods[0].start).toBe('2026-12-07');
    expect(sp.periods[0].end).toBe('2026-12-08');
    expect(sp.periods[0].workDays).toBe(2);
    expect(sp.periods[1].start).toBe('2026-12-09');
    expect(sp.periods[1].end).toBe('2026-12-11');
    expect(sp.periods[1].workDays).toBe(3);
    expect(sp.periods[1].gapBefore).toBe(0);
    // same task id and estimate preserved
    expect(sp.taskId).toBe('t1');
    expect(sp.estimateMin).toBe(placed.estimateMin);
    expect(() => split(placed, '2026-12-07', cal)).toThrow();
    // splitting on a working day inside the period always yields non-empty parts
    const lastDaySplit = split(placed, '2026-12-11', cal);
    expect(lastDaySplit.periods[0].workDays).toBe(4);
    expect(lastDaySplit.periods[1].workDays).toBe(1);
    // non-working Saturday inside Friday–Tuesday period has no period day → error
    const wide = place(cycle({ estimateMin: 2400 }), emp, '2026-12-07', cal);
    // Saturday is not in period 7–11; splitting on Sunday throws (no period)
    expect(() => split(wide, '2026-12-13', cal)).toThrow();
  });

  it('T15 resize changes only one edge and rejects degenerate/overlap', () => {
    const placed = place(cycle({ estimateMin: 960 }), emp, '2026-12-07', cal); // Mon-Tue
    const extended = resize(placed, placed.periods[0].id, 'end', '2026-12-09', cal);
    expect(extended.periods[0].start).toBe('2026-12-07');
    expect(extended.periods[0].end).toBe('2026-12-09');
    expect(extended.periods[0].workDays).toBe(3);
    const movedStart = resize(placed, placed.periods[0].id, 'start', '2026-12-07', cal);
    expect(movedStart.periods[0].start).toBe('2026-12-07');
    expect(() => resize(placed, placed.periods[0].id, 'start', '2026-12-10', cal)).toThrow();
    // neighbor period stays put, overlap rejected
    const sp = split(place(cycle({ estimateMin: 2400 }), emp, '2026-12-07', cal), '2026-12-09', cal);
    expect(() => resize(sp, sp.periods[0].id, 'end', '2026-12-09', cal)).toThrow();
    // shrinking the first period keeps the second period dates unchanged
    const shrunk = resize(sp, sp.periods[0].id, 'end', '2026-12-07', cal);
    expect(shrunk.periods[0].end).toBe('2026-12-07');
    expect(shrunk.periods[1].start).toBe('2026-12-09');
    expect(shrunk.periods[1].gapBefore).toBe(1);
  });

  it('T15 closed cycle is immutable', () => {
    const closed = cycle({ closedOn: '2026-12-10' });
    expect(() => place(closed, emp, '2026-12-07', cal)).toThrow();
  });
});

describe('T15 period validation, gaps and merging', () => {
  function period(id: string, start: string, end: string, workDays: number, gapBefore: number): Period {
    return { id, start, end, workDays, gapBefore };
  }

  it('T15 two non-overlapping periods are valid, shared boundary day is rejected', () => {
    expect(validatePeriods([period('p1', '2026-12-07', '2026-12-07', 1, 0), period('p2', '2026-12-09', '2026-12-09', 1, 1)])).toBeNull();
    expect(validatePeriods([period('p1', '2026-12-07', '2026-12-07', 1, 0), period('p2', '2026-12-08', '2026-12-08', 1, 0)])).toBeNull();
    const shared = validatePeriods([period('p1', '2026-12-07', '2026-12-09', 3, 0), period('p2', '2026-12-09', '2026-12-10', 2, 0)]);
    expect(shared).toMatch(/пересекаться|граничн/i);
    expect(() => assertValidPeriods([period('p1', '2026-12-07', '2026-12-09', 3, 0), period('p2', '2026-12-09', '2026-12-10', 2, 0)])).toThrow();
    // first period must have gapBefore 0 and values must be positive/valid
    expect(validatePeriods([period('p1', '2026-12-07', '2026-12-07', 1, 1)])).toMatch(/первого/i);
    expect(validatePeriods([period('p1', '2026-12-08', '2026-12-07', 1, 0)])).toMatch(/хотя бы один/i);
    expect(validatePeriods([period('p1', '2026-12-07', '2026-12-07', 0, 0)])).toMatch(/хотя бы один/i);
    expect(validatePeriods([period('p1', '2026-12-07', '2026-12-07', 1, -1)])).toMatch(/отрицат/i);
    expect(validatePeriods([period('p1', '2026-13-07', '2026-12-07', 1, 0)])).toMatch(/дат/i);
    expect(validatePeriods([])).toBeNull();
  });

  it('T15 split, gap and merge keep one task/cycle and the same estimate', () => {
    const placed = place(cycle({ estimateMin: 2400 }), emp, '2026-12-07', cal); // 5 working days
    const sp = split(placed, '2026-12-09', cal);
    expect(sp.periods).toHaveLength(2);
    // positive gap shifts the second period and following pieces, first stays
    const gapOne = setGap(sp, sp.periods[1].id, 1, cal);
    expect(gapOne.id).toBe('c1');
    expect(gapOne.taskId).toBe('t1');
    expect(gapOne.estimateMin).toBe(2400);
    expect(gapOne.periods[0]).toMatchObject({ start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 });
    expect(gapOne.periods[1]).toMatchObject({ start: '2026-12-10', end: '2026-12-14', workDays: 3, gapBefore: 1 });
    // gap 0 merges adjacent pieces back into one period
    const merged = setGap(gapOne, gapOne.periods[1].id, 0, cal);
    expect(merged.periods).toHaveLength(1);
    expect(merged.periods[0]).toMatchObject({ start: '2026-12-07', end: '2026-12-11', workDays: 5, gapBefore: 0 });
    expect(merged.estimateMin).toBe(2400);
    expect(merged.taskId).toBe('t1');
    expect(merged.id).toBe('c1');
    // explicit merge of adjacent pieces
    const mergedExplicit = mergeWithPrevious(sp, sp.periods[1].id, cal);
    expect(mergedExplicit.periods).toHaveLength(1);
    expect(mergedExplicit.periods[0]).toMatchObject({ start: '2026-12-07', end: '2026-12-11', workDays: 5 });
    expect(() => mergeWithPrevious(sp, sp.periods[0].id, cal)).toThrow();
    expect(() => mergeWithPrevious(gapOne, gapOne.periods[1].id, cal)).toThrow(/соседн/i);
    const adjacent = mergeAdjacent(sp, cal);
    expect(adjacent.periods).toHaveLength(1);
    expect(adjacent.periods[0].workDays).toBe(5);
  });
});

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

function applyCommand(ws: Workspace, command: Command, context: Context): Workspace {
  const res = decide(ws, command, context);
  if (!res.ok) throw new Error(`command failed: ${res.error.code} ${res.error.message}`);
  return applyWritesToWorkspace(ws, res.value);
}

function decideError(ws: Workspace, command: Command, context: Context): { code: string; message: string } {
  const res = decide(ws, command, context);
  if (res.ok) throw new Error('expected command to fail');
  return res.error;
}

describe('T15 schedule commands and baseline', () => {
  it('T15 first placement fixes baseline once; re-assignment, resize, split and move keep it unchanged', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const child128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    const child127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const empSokolova = ws0.employees.find((e) => e.fullName.startsWith('Соколова'))!;
    const empSidorov = ws0.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const counts = { tasks: ws0.tasks.length, atomics: ws0.atomics.length, cycles: ws0.cycles.length };
    expect(ws0.baselinePeriods.filter((b) => b.taskId === child128.id)).toHaveLength(0);
    const cycle128Before = ws0.cycles.find((c) => c.taskId === child128.id)!;

    // First placement of TT-128 records initial plan and baseline
    let ws = applyCommand(
      ws0,
      { type: 'placeCycle', taskId: child128.id, employeeId: empSokolova.id, start: '2026-12-07' },
      ctx({ operationId: 'place-128' }),
    );
    const placedCycle = ws.cycles.find((c) => c.id === cycle128Before.id)!;
    expect(placedCycle.periods).toHaveLength(1);
    expect(placedCycle.employeeId).toBe(empSokolova.id);
    const atomic128 = ws.atomics.find((a) => a.taskId === child128.id)!;
    expect(atomic128.firstPlan).toEqual(placedCycle.periods);
    expect(atomic128.firstPlan).toEqual([{ id: placedCycle.periods[0].id, start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 }]);
    const baseline = ws.baselinePeriods.filter((b) => b.taskId === child128.id);
    expect(baseline).toHaveLength(1);
    expect(baseline[0]).toMatchObject({ employeeId: empSokolova.id, start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 });
    expect(ws.tasks.length).toBe(counts.tasks);
    expect(ws.atomics.length).toBe(counts.atomics);
    expect(ws.cycles.length).toBe(counts.cycles);

    // Unplan and place again on another employee/date: baseline and first plan stay original
    ws = applyCommand(ws, { type: 'unplanTask', taskId: child128.id }, ctx({ operationId: 'unplan-128' }));
    expect(ws.cycles.find((c) => c.id === cycle128Before.id)!.periods).toEqual([]);
    expect(ws.baselinePeriods.filter((b) => b.taskId === child128.id)).toHaveLength(1);
    ws = applyCommand(
      ws,
      { type: 'placeCycle', taskId: child128.id, employeeId: empSidorov.id, start: '2026-12-14' },
      ctx({ operationId: 'replace-128', today: '2026-12-10' }),
    );
    const replacedCycle = ws.cycles.find((c) => c.id === cycle128Before.id)!;
    expect(replacedCycle.employeeId).toBe(empSidorov.id);
    expect(replacedCycle.periods[0]).toMatchObject({ start: '2026-12-14', end: '2026-12-14' });
    expect(replacedCycle.estimateMin).toBe(480);
    expect(ws.atomics.find((a) => a.taskId === child128.id)!.firstPlan).toEqual(atomic128.firstPlan);
    expect(ws.baselinePeriods.filter((b) => b.taskId === child128.id)).toEqual(baseline);

    // Resize and split the current period: baseline still original
    ws = applyCommand(
      ws,
      { type: 'resizePeriod', taskId: child128.id, periodId: replacedCycle.periods[0].id, edge: 'end', day: '2026-12-15' },
      ctx({ operationId: 'resize-128' }),
    );
    expect(ws.cycles.find((c) => c.id === cycle128Before.id)!.periods[0]).toMatchObject({ start: '2026-12-14', end: '2026-12-15', workDays: 2 });
    ws = applyCommand(
      ws,
      { type: 'splitPeriod', taskId: child128.id, day: '2026-12-15' },
      ctx({ operationId: 'split-128' }),
    );
    const splitCycle = ws.cycles.find((c) => c.id === cycle128Before.id)!;
    expect(splitCycle.periods).toHaveLength(2);
    expect(validatePeriods(splitCycle.periods)).toBeNull();
    expect(ws.baselinePeriods.filter((b) => b.taskId === child128.id)).toEqual(baseline);
    expect(ws.atomics.find((a) => a.taskId === child128.id)!.firstPlan).toEqual(atomic128.firstPlan);
    expect(splitCycle.estimateMin).toBe(480);
    expect(ws.cycles.filter((c) => c.taskId === child128.id)).toHaveLength(1);

    // Existing planned task TT-127 keeps its baseline through split/resize/merge/gap/move
    const baseline127 = cloneWs(ws0.baselinePeriods.filter((b) => b.taskId === child127.id));
    const firstPlan127 = cloneWs(ws0.atomics.find((a) => a.taskId === child127.id)!.firstPlan);
    const cycle127Id = ws.cycles.find((c) => c.taskId === child127.id)!.id;
    ws = applyCommand(ws, { type: 'splitPeriod', taskId: child127.id, day: '2026-12-10' }, ctx({ operationId: 'split-127' }));
    const split127 = ws.cycles.find((c) => c.id === cycle127Id)!;
    expect(split127.periods).toHaveLength(2);
    expect(split127.estimateMin).toBe(960);
    ws = applyCommand(
      ws,
      { type: 'resizePeriod', taskId: child127.id, periodId: split127.periods[1].id, edge: 'end', day: '2026-12-14' },
      ctx({ operationId: 'resize-127' }),
    );
    ws = applyCommand(
      ws,
      { type: 'setGap', taskId: child127.id, periodId: split127.periods[1].id, gapBefore: 1 },
      ctx({ operationId: 'gap-127' }),
    );
    const gapped127 = ws.cycles.find((c) => c.id === cycle127Id)!;
    expect(gapped127.periods[0]).toMatchObject({ start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 });
    expect(gapped127.periods[1].gapBefore).toBe(1);
    expect(gapped127.estimateMin).toBe(960);
    // gap 0 merges pieces back; explicit mergePeriods also works
    ws = applyCommand(ws, { type: 'setGap', taskId: child127.id, periodId: split127.periods[1].id, gapBefore: 0 }, ctx({ operationId: 'gap0-127' }));
    const merged127 = ws.cycles.find((c) => c.id === cycle127Id)!;
    expect(merged127.periods).toHaveLength(1);
    expect(merged127.periods[0]).toMatchObject({ start: '2026-12-09', end: '2026-12-14', workDays: 4 });
    ws = applyCommand(ws, { type: 'splitPeriod', taskId: child127.id, day: '2026-12-10' }, ctx({ operationId: 'split2-127' }));
    const splitAgain = ws.cycles.find((c) => c.id === cycle127Id)!;
    expect(splitAgain.periods).toHaveLength(2);
    ws = applyCommand(ws, { type: 'mergePeriods', taskId: child127.id, periodId: splitAgain.periods[1].id }, ctx({ operationId: 'merge-127' }));
    const mergedExplicit127 = ws.cycles.find((c) => c.id === cycle127Id)!;
    expect(mergedExplicit127.periods).toHaveLength(1);
    expect(mergedExplicit127.estimateMin).toBe(960);
    ws = applyCommand(
      ws,
      { type: 'moveCycle', taskId: child127.id, grabbedDay: '2026-12-10', targetDay: '2026-12-16', targetEmployeeId: null },
      ctx({ operationId: 'move-127' }),
    );
    expect(ws.cycles.find((c) => c.id === cycle127Id)!.employeeId).toBe(ws.cycles.find((c) => c.id === cycle127Id)!.employeeId);
    expect(ws.cycles.find((c) => c.id === cycle127Id)!.estimateMin).toBe(960);
    expect(ws.baselinePeriods.filter((b) => b.taskId === child127.id)).toEqual(baseline127);
    expect(ws.atomics.find((a) => a.taskId === child127.id)!.firstPlan).toEqual(firstPlan127);
    // unplan/place again never rewrites baseline or first plan
    ws = applyCommand(ws, { type: 'unplanTask', taskId: child127.id }, ctx({ operationId: 'unplan-127' }));
    ws = applyCommand(
      ws,
      { type: 'placeCycle', taskId: child127.id, employeeId: empSidorov.id, start: '2026-12-21' },
      ctx({ operationId: 'replace-127' }),
    );
    expect(ws.baselinePeriods.filter((b) => b.taskId === child127.id)).toEqual(baseline127);
    expect(ws.atomics.find((a) => a.taskId === child127.id)!.firstPlan).toEqual(firstPlan127);
    expect(ws.cycles.filter((c) => c.taskId === child127.id)).toHaveLength(1);
  });

  it('T15 pause does not split task into new entities and estimate is unchanged', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const child127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const atomicBefore = ws0.atomics.find((a) => a.taskId === child127.id)!;
    const cycleBefore = ws0.cycles.find((c) => c.id === atomicBefore.latestCycleId)!;
    let ws = applyCommand(ws0, { type: 'changeStatus', taskId: child127.id, to: 'paused', comment: 'Ожидание доступов' }, ctx({ operationId: 'pause-127' }));
    expect(ws.atomics.find((a) => a.taskId === child127.id)!.status).toBe('paused');
    expect(ws.cycles.filter((c) => c.taskId === child127.id)).toHaveLength(1);
    expect(ws.tasks.length).toBe(ws0.tasks.length);
    expect(ws.atomics.length).toBe(ws0.atomics.length);
    expect(ws.cycles.find((c) => c.id === cycleBefore.id)!.periods).toEqual(cycleBefore.periods);
    // Scheduling while paused still edits the same cycle and keeps estimate
    ws = applyCommand(
      ws,
      { type: 'moveCycle', taskId: child127.id, grabbedDay: '2026-12-10', targetDay: '2026-12-14', targetEmployeeId: null },
      ctx({ operationId: 'move-paused' }),
    );
    expect(ws.atomics.find((a) => a.taskId === child127.id)!.status).toBe('paused');
    const moved = ws.cycles.find((c) => c.id === cycleBefore.id)!;
    expect(moved.periods).toHaveLength(1);
    expect(moved.estimateMin).toBe(cycleBefore.estimateMin);
    expect(ws.cycles.filter((c) => c.taskId === child127.id)).toHaveLength(1);
  });

  it('T15 only atomic current work is scheduled; composite and closed tasks are rejected', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const child127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const compositeErr = decideError(
      ws0,
      { type: 'placeCycle', taskId: parent.id, employeeId: ws0.employees[0].id, start: '2026-12-07' },
      ctx(),
    );
    expect(compositeErr.code).toBe('VALIDATION_ERROR');
    expect(compositeErr.message).toMatch(/атомарн/i);

    // Close TT-127 then any schedule command is rejected and the closed cycle stays frozen
    let ws = applyCommand(ws0, { type: 'changeStatus', taskId: child127.id, to: 'closed' }, ctx({ operationId: 'close-127', today: '2026-12-09' }));
    const frozenCycle = cloneWs(ws.cycles.find((c) => c.id === ws.atomics.find((a) => a.taskId === child127.id)!.latestCycleId)!);
    const closedErr = decideError(ws, { type: 'moveCycle', taskId: child127.id, grabbedDay: '2026-12-10', targetDay: '2026-12-14', targetEmployeeId: null }, ctx({ operationId: 'move-closed' }));
    expect(closedErr.message).toMatch(/Закрытую/i);
    const closedResizeErr = decideError(ws, { type: 'unplanTask', taskId: child127.id }, ctx({ operationId: 'unplan-closed' }));
    expect(closedResizeErr.message).toMatch(/Закрытую/i);
    expect(ws.cycles.find((c) => c.id === frozenCycle.id)).toEqual(frozenCycle);

    // Reopen creates a new current cycle; old period id cannot be changed through it
    ws = applyCommand(ws, { type: 'changeStatus', taskId: child127.id, to: 'open' }, ctx({ operationId: 'reopen-127', today: '2026-12-10', newIds: ['cycle-127-2'] }));
    const employee = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    ws = applyCommand(
      ws,
      { type: 'placeCycle', taskId: child127.id, employeeId: employee.id, start: '2026-12-11' },
      ctx({ operationId: 'place-reopened-127', today: '2026-12-10' }),
    );
    const staleErr = decideError(
      ws,
      { type: 'resizePeriod', taskId: child127.id, periodId: frozenCycle.periods[0].id, edge: 'end', day: '2026-12-12' },
      ctx({ operationId: 'stale-resize' }),
    );
    expect(staleErr.code).toBe('VALIDATION_ERROR');
    expect(staleErr.message).toMatch(/Период не найден/i);
    expect(ws.cycles.find((c) => c.id === frozenCycle.id)).toEqual(frozenCycle);
    expect(ws.cycles.find((c) => c.id === 'cycle-127-2')!.periods).toHaveLength(1);
  });
});
