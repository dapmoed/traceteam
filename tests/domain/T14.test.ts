import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { applyWritesToWorkspace } from '../../src/dev/fakeAdapter';
import { decide } from '../../src/application/commands';
import type { Command } from '../../src/application/contracts';
import {
  DeadlineError,
  correctClosedOn,
  deadlineResult,
  effectiveClose,
  renegotiate,
  syncParentClosure,
} from '../../src/domain/deadlines';
import { parentSummary } from '../../src/domain/status';
import { cloneWs, type Composite, type Context, type Workspace } from '../../src/domain/model';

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

function composite(over: Partial<Composite> = {}): Composite {
  return {
    taskId: 'p1',
    leadAnalystId: null,
    initialDeadline: '2026-12-24',
    deadline: '2026-12-24',
    closedOn: null,
    correctedClosedOn: null,
    deadlineAtClose: null,
    ...over,
  };
}

function applyCommand(ws: Workspace, command: Command, context: Context): { ws: Workspace; changes: Array<{ entityKind: string; type: string; before: unknown; after: unknown; comment?: string | null }> } {
  const res = decide(ws, command, context);
  if (!res.ok) throw new Error(`command failed: ${res.error.code} ${res.error.message}`);
  return {
    ws: applyWritesToWorkspace(ws, res.value),
    changes: res.value.changes.map((c) => ({ entityKind: c.entityKind, type: c.type, before: c.before, after: c.after, comment: c.comment ?? null })),
  };
}

describe('T14 renegotiate Agreed deadline', () => {
  it('T14 renegotiate 24 → 28 → 29 keeps initial deadline, records one event per change, repeat 29 adds nothing', () => {
    const parent = composite();
    const first = renegotiate(parent, '2026-12-28', null, ctx({ operationId: 'op-1', today: '2026-12-10' }));
    expect(first.composite.initialDeadline).toBe('2026-12-24');
    expect(first.composite.deadline).toBe('2026-12-28');
    expect(first.changes).toHaveLength(1);
    expect(first.changes[0]).toMatchObject({
      entityKind: 'composite',
      entityId: 'p1',
      type: 'deadline_changed',
      before: { deadline: '2026-12-24' },
      after: { deadline: '2026-12-28' },
      comment: null,
    });
    const historyRow1 = first.writes.find((w) => w.entity === 'deadline_change')!;
    expect(historyRow1.data).toMatchObject({ taskId: 'p1', oldDay: '2026-12-24', newDay: '2026-12-28', comment: null });
    const compositeWrite = first.writes.find((w) => w.entity === 'composite')!;
    expect(compositeWrite.data).toMatchObject({ initialDeadline: '2026-12-24', deadline: '2026-12-28' });
    // One operation: update current deadline and add history row + one event change
    expect(first.writes.filter((w) => w.entity === 'deadline_change')).toHaveLength(1);

    const second = renegotiate(first.composite, '2026-12-29', 'Согласовано с заказчиком', ctx({ operationId: 'op-2', today: '2026-12-11' }));
    expect(second.composite.deadline).toBe('2026-12-29');
    expect(second.composite.initialDeadline).toBe('2026-12-24');
    expect(second.changes).toHaveLength(1);
    expect(second.changes[0]).toMatchObject({
      type: 'deadline_changed',
      before: { deadline: '2026-12-28' },
      after: { deadline: '2026-12-29' },
      comment: 'Согласовано с заказчиком',
    });
    const historyRow2 = second.writes.find((w) => w.entity === 'deadline_change')!;
    expect(historyRow2.data).toMatchObject({ taskId: 'p1', oldDay: '2026-12-28', newDay: '2026-12-29', comment: 'Согласовано с заказчиком' });

    // Repeat 29 December: no actual change, so no third event
    const repeat = renegotiate(second.composite, '2026-12-29', null, ctx({ operationId: 'op-3' }));
    expect(repeat.writes).toEqual([]);
    expect(repeat.changes).toEqual([]);
    expect(repeat.composite.deadline).toBe('2026-12-29');

    // Clearing or invalid date is rejected
    expect(() => renegotiate(parent, '', null, ctx())).toThrow(DeadlineError);
    expect(() => renegotiate(parent, '2026-13-40', null, ctx())).toThrow(DeadlineError);
  });

  it('T14 renegotiate via command updates current deadline only and moving sub-tasks does not distort it', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const comp0 = ws0.composites.find((c) => c.taskId === parent.id)!;
    const childSnapshots = cloneWs({
      tasks: ws0.tasks.filter((t) => t.parentId === parent.id),
      atomics: ws0.atomics.filter((a) => ws0.tasks.some((t) => t.parentId === parent.id && t.id === a.taskId)),
      cycles: ws0.cycles.filter((c) => ws0.tasks.some((t) => t.parentId === parent.id && t.id === c.taskId)),
    });

    const reneg = applyCommand(
      ws0,
      { type: 'renegotiateDeadline', taskId: parent.id, day: '2026-12-24', comment: null },
      ctx({ operationId: 'op-reneg', today: '2026-12-10' }),
    );
    expect(reneg.ws.deadlineChanges).toHaveLength(1);
    const comp = reneg.ws.composites.find((c) => c.taskId === parent.id)!;
    expect(comp.initialDeadline).toBe(comp0.initialDeadline);
    expect(comp.deadline).toBe('2026-12-24');
    expect(reneg.changes.filter((c) => c.entityKind === 'composite' && c.type === 'deadline_changed')).toHaveLength(1);
    // Children are not touched by renegotiation
    expect(
      cloneWs({
        tasks: reneg.ws.tasks.filter((t) => t.parentId === parent.id),
        atomics: reneg.ws.atomics.filter((a) => reneg.ws.tasks.some((t) => t.parentId === parent.id && t.id === a.taskId)),
        cycles: reneg.ws.cycles.filter((c) => reneg.ws.tasks.some((t) => t.parentId === parent.id && t.id === c.taskId)),
      }),
    ).toEqual(childSnapshots);
    // Repeat via command is a no-op
    const repeatRes = decide(reneg.ws, { type: 'renegotiateDeadline', taskId: parent.id, day: '2026-12-24', comment: null }, ctx({ operationId: 'op-repeat' }));
    expect(repeatRes.ok).toBe(true);
    if (repeatRes.ok) {
      expect(repeatRes.value.writes).toEqual([]);
      expect(repeatRes.value.changes).toEqual([]);
    }

    // Moving a child cycle does not change agreed deadline or initial deadline
    const child127 = reneg.ws.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const moved = applyCommand(
      reneg.ws,
      { type: 'moveCycle', taskId: child127.id, grabbedDay: '2026-12-10', targetDay: '2026-12-14', targetEmployeeId: null },
      ctx({ operationId: 'op-move', today: '2026-12-11' }),
    );
    const compAfterMove = moved.ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compAfterMove.initialDeadline).toBe(comp0.initialDeadline);
    expect(compAfterMove.deadline).toBe('2026-12-24');
    expect(compAfterMove.closedOn).toBeNull();
    expect(compAfterMove.deadlineAtClose).toBeNull();
    expect(moved.ws.deadlineChanges).toHaveLength(1);
  });
});

describe('T14 effective close date and deadline result', () => {
  it('T14 equality counts as on time; correction changes both indicators without changing closedOn', () => {
    const closed = composite({
      initialDeadline: '2026-12-10',
      deadline: '2026-12-12',
      closedOn: '2026-12-10',
      correctedClosedOn: null,
      deadlineAtClose: '2026-12-12',
    });
    expect(effectiveClose(closed)).toBe('2026-12-10');
    const result = deadlineResult(closed);
    expect(result).toMatchObject({
      closed: true,
      effectiveClose: '2026-12-10',
      closedOn: '2026-12-10',
      correctedClosedOn: null,
      initialDeadline: '2026-12-10',
      deadline: '2026-12-12',
      deadlineAtClose: '2026-12-12',
      reportMonth: '2026-12',
      metCurrent: true,
      metInitial: true, // equality to initial deadline counts as met
    });

    // Manual correction to 13 December breaks both indicators
    const corrected = correctClosedOn(closed, '2026-12-13', ctx({ operationId: 'op-corr', today: '2026-12-14' }));
    expect(corrected.composite.closedOn).toBe('2026-12-10'); // original date preserved
    expect(corrected.composite.correctedClosedOn).toBe('2026-12-13');
    expect(corrected.changes).toHaveLength(1);
    expect(corrected.changes[0]).toMatchObject({
      entityKind: 'composite',
      entityId: 'p1',
      type: 'closed_on_corrected',
      before: { correctedClosedOn: null, closedOn: '2026-12-10' },
      after: { correctedClosedOn: '2026-12-13', closedOn: '2026-12-10' },
    });
    const afterCorrection = deadlineResult(corrected.composite);
    expect(afterCorrection).toMatchObject({
      closed: true,
      effectiveClose: '2026-12-13',
      closedOn: '2026-12-10',
      correctedClosedOn: '2026-12-13',
      metCurrent: false,
      metInitial: false,
    });
    expect(effectiveClose(corrected.composite)).toBe('2026-12-13');

    // Clearing correction returns the automatic close date
    const cleared = correctClosedOn(corrected.composite, null, ctx({ operationId: 'op-corr-clear' }));
    expect(cleared.composite.closedOn).toBe('2026-12-10');
    expect(cleared.composite.correctedClosedOn).toBeNull();
    expect(deadlineResult(cleared.composite).metCurrent).toBe(true);
    // No-op correction creates no event
    const same = correctClosedOn(cleared.composite, null, ctx({ operationId: 'op-same' }));
    expect(same.writes).toEqual([]);
    expect(same.changes).toEqual([]);

    // Open parent has no close date and no met flags
    const open = composite({ initialDeadline: '2026-12-10', deadline: '2026-12-12' });
    expect(effectiveClose(open)).toBeNull();
    expect(deadlineResult(open)).toMatchObject({ closed: false, effectiveClose: null, reportMonth: null, metCurrent: null, metInitial: null });
    expect(() => correctClosedOn(open, '2026-12-11', ctx())).toThrow(DeadlineError);
  });

  it('T14 closing 31 January then correcting to 1 February changes reporting month, closure event stays in January', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    // Replace demo deadline with a January scenario: initial 31 Jan, current 5 Feb
    const ws1 = cloneWs(ws0);
    const compIdx = ws1.composites.findIndex((c) => c.taskId === parent.id);
    ws1.composites[compIdx] = {
      ...ws1.composites[compIdx],
      initialDeadline: '2027-01-31',
      deadline: '2027-02-05',
      closedOn: null,
      correctedClosedOn: null,
      deadlineAtClose: null,
    };
    // Close all three children; the last one closes on 31 January
    let ws = ws1;
    ws = applyCommand(ws, { type: 'changeStatus', taskId: ws.tasks.find((t) => t.jiraKey === 'TT-126')!.id, to: 'closed' }, ctx({ operationId: 'c1', today: '2027-01-29' })).ws;
    ws = applyCommand(ws, { type: 'changeStatus', taskId: ws.tasks.find((t) => t.jiraKey === 'TT-127')!.id, to: 'closed' }, ctx({ operationId: 'c2', today: '2027-01-30' })).ws;
    const lastClose = applyCommand(
      ws,
      { type: 'changeStatus', taskId: ws.tasks.find((t) => t.jiraKey === 'TT-128')!.id, to: 'closed' },
      ctx({ operationId: 'c3', today: '2027-01-31' }),
    );
    ws = lastClose.ws;
    const closureChange = lastClose.changes.find((c) => c.entityKind === 'composite' && c.type === 'closed')!;
    expect(closureChange).toBeTruthy();
    expect(closureChange.after).toMatchObject({ closedOn: '2027-01-31', deadlineAtClose: '2027-02-05' });
    let comp = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(comp.closedOn).toBe('2027-01-31');
    expect(comp.correctedClosedOn).toBeNull();
    expect(comp.deadlineAtClose).toBe('2027-02-05');
    const beforeCorrection = deadlineResult(comp);
    expect(beforeCorrection).toMatchObject({
      closed: true,
      effectiveClose: '2027-01-31',
      reportMonth: '2027-01',
      metCurrent: true,
      metInitial: true,
    });
    const childrenSnapshot = cloneWs({
      tasks: ws.tasks.filter((t) => t.parentId === parent.id),
      atomics: ws.atomics.filter((a) => ws.tasks.some((t) => t.parentId === parent.id && t.id === a.taskId)),
      cycles: ws.cycles.filter((c) => ws.tasks.some((t) => t.parentId === parent.id && t.id === c.taskId)),
    });

    // Correct the close date to 1 February: report month moves, closure change stays on 31 January
    const corr = applyCommand(
      ws,
      { type: 'correctClosedOn', taskId: parent.id, day: '2027-02-01' },
      ctx({ operationId: 'corr', today: '2027-02-01' }),
    );
    ws = corr.ws;
    comp = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(comp.closedOn).toBe('2027-01-31');
    expect(comp.correctedClosedOn).toBe('2027-02-01');
    expect(comp.initialDeadline).toBe('2027-01-31');
    expect(comp.deadline).toBe('2027-02-05');
    const afterCorrection = deadlineResult(comp);
    expect(afterCorrection).toMatchObject({
      closed: true,
      effectiveClose: '2027-02-01',
      reportMonth: '2027-02',
      metCurrent: true,
      metInitial: false,
    });
    // Children and parent status/progress are not changed by correction
    expect(
      cloneWs({
        tasks: ws.tasks.filter((t) => t.parentId === parent.id),
        atomics: ws.atomics.filter((a) => ws.tasks.some((t) => t.parentId === parent.id && t.id === a.taskId)),
        cycles: ws.cycles.filter((c) => ws.tasks.some((t) => t.parentId === parent.id && t.id === c.taskId)),
      }),
    ).toEqual(childrenSnapshot);
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'closed', closed: 3, total: 3, percent: 100 });
    // Correction event happened in February; the earlier closure change was recorded on 31 January
    const corrChange = corr.changes.find((c) => c.entityKind === 'composite' && c.type === 'closed_on_corrected')!;
    expect(corrChange).toBeTruthy();
    expect(deadlineResult(comp).closed).toBe(true);
  });
});

describe('T14 parent closure on last child, reopen and composition change', () => {
  it('T14 closing last child sets closedOn and deadlineAtClose; reopen clears current close and keeps snapshot in history', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const c126 = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!;
    const c127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const c128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;
    const comp0 = ws0.composites.find((c) => c.taskId === parent.id)!;

    let ws = applyCommand(ws0, { type: 'changeStatus', taskId: c126.id, to: 'closed' }, ctx({ operationId: 'c1', today: '2026-12-09' })).ws;
    ws = applyCommand(ws, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx({ operationId: 'c2', today: '2026-12-10' })).ws;
    // Still one open child: parent is not closed yet
    expect(ws.composites.find((c) => c.taskId === parent.id)!.closedOn).toBeNull();
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });

    const last = applyCommand(ws, { type: 'changeStatus', taskId: c128.id, to: 'closed' }, ctx({ operationId: 'c3', today: '2026-12-15' }));
    ws = last.ws;
    const compClosed = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compClosed.closedOn).toBe('2026-12-15');
    expect(compClosed.correctedClosedOn).toBeNull();
    expect(compClosed.deadlineAtClose).toBe(comp0.deadline);
    expect(compClosed.initialDeadline).toBe(comp0.initialDeadline);
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'closed', closed: 3, total: 3, percent: 100 });
    const closedChange = last.changes.find((c) => c.entityKind === 'composite' && c.type === 'closed')!;
    expect(closedChange.before).toMatchObject({ closedOn: null });
    expect(closedChange.after).toMatchObject({ closedOn: '2026-12-15', deadlineAtClose: comp0.deadline });

    // Manual correction touches only composite
    const corrected = applyCommand(ws, { type: 'correctClosedOn', taskId: parent.id, day: '2026-12-14' }, ctx({ operationId: 'corr', today: '2026-12-16' }));
    ws = corrected.ws;
    const compCorrected = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compCorrected.closedOn).toBe('2026-12-15');
    expect(compCorrected.correctedClosedOn).toBe('2026-12-14');
    expect(deadlineResult(compCorrected).effectiveClose).toBe('2026-12-14');
    expect(parentSummary(ws, parent.id).status).toBe('closed');

    // Reopen one child: current close date is cleared, history snapshot stays in changes
    const reopen = applyCommand(
      ws,
      { type: 'changeStatus', taskId: c127.id, to: 'open' },
      ctx({ operationId: 'reopen', today: '2026-12-16', newIds: ['cycle-tt127-2'] }),
    );
    ws = reopen.ws;
    const compReopened = ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compReopened.closedOn).toBeNull();
    expect(compReopened.correctedClosedOn).toBeNull();
    expect(compReopened.deadlineAtClose).toBeNull();
    expect(compReopened.initialDeadline).toBe(comp0.initialDeadline);
    expect(compReopened.deadline).toBe(comp0.deadline);
    expect(parentSummary(ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });
    const reopenChange = reopen.changes.find((c) => c.entityKind === 'composite' && c.type === 'reopened')!;
    expect(reopenChange).toBeTruthy();
    expect(reopenChange.before).toMatchObject({ closedOn: '2026-12-15', correctedClosedOn: '2026-12-14', deadlineAtClose: comp0.deadline });
    expect(reopenChange.after).toMatchObject({ closedOn: null, correctedClosedOn: null, deadlineAtClose: null });
    expect(deadlineResult(compReopened)).toMatchObject({ closed: false, effectiveClose: null, metCurrent: null, metInitial: null });

    // Close again: new date is used, previous closure stays in history
    const reclose = applyCommand(ws, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx({ operationId: 'reclose', today: '2026-12-17' }));
    const compReclosed = reclose.ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compReclosed.closedOn).toBe('2026-12-17');
    expect(compReclosed.deadlineAtClose).toBe(comp0.deadline);
    expect(deadlineResult(compReclosed).effectiveClose).toBe('2026-12-17');
    // History: first closure (15 Dec) and second closure (17 Dec) are separate events
    const closureEvents = [last, reclose].map((r) => r.changes.find((c) => c.entityKind === 'composite' && c.type === 'closed')!).map((c) => (c.after as { closedOn: string }).closedOn);
    expect(closureEvents).toEqual(['2026-12-15', '2026-12-17']);
  });

  it('T14 composition change reopens or closes parent automatically', () => {
    const ws0 = makeDemo(42, '2026-12-09');
    const parent = ws0.tasks.find((t) => t.jiraKey === 'TT-125')!;
    const c126 = ws0.tasks.find((t) => t.jiraKey === 'TT-126')!;
    const c127 = ws0.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const c128 = ws0.tasks.find((t) => t.jiraKey === 'TT-128')!;

    // Close two children, then trash the open third one: composition change closes the parent
    let ws = applyCommand(ws0, { type: 'changeStatus', taskId: c126.id, to: 'closed' }, ctx({ operationId: 'c1', today: '2026-12-09' })).ws;
    ws = applyCommand(ws, { type: 'changeStatus', taskId: c127.id, to: 'closed' }, ctx({ operationId: 'c2', today: '2026-12-10' })).ws;
    expect(ws.composites.find((c) => c.taskId === parent.id)!.closedOn).toBeNull();
    const wsTrashed = cloneWs(ws);
    const idx = wsTrashed.tasks.findIndex((t) => t.id === c128.id);
    wsTrashed.tasks[idx] = { ...wsTrashed.tasks[idx], trashGroupId: 'trash-1' };
    const sync = syncParentClosure(wsTrashed, parent.id, ctx({ operationId: 'sync-1', today: '2026-12-11' }));
    expect(sync).not.toBeNull();
    const compClosed = sync!.composite;
    expect(compClosed.closedOn).toBe('2026-12-11');
    expect(compClosed.deadlineAtClose).toBe(ws.composites.find((c) => c.taskId === parent.id)!.deadline);
    expect(sync!.changes[0]).toMatchObject({ type: 'closed', entityKind: 'composite', before: { closedOn: null } });
    // Applying the sync write to the workspace makes parent 100% closed
    const wsAfterClose = applyWritesToWorkspace(wsTrashed, {
      operationId: 'sync-1',
      generationId: ws.generationId,
      expectedRev: ws.rev,
      meetingId: null,
      writes: sync!.writes.map((w) => ({ entity: w.entity, op: w.op, id: w.id, data: w.data })),
      changes: [],
    });
    expect(parentSummary(wsAfterClose, parent.id)).toEqual({ status: 'closed', closed: 2, total: 2, percent: 100 });

    // Adding a new open child via createAtomic reopens the closed parent
    const add = applyCommand(
      wsAfterClose,
      { type: 'createAtomic', input: { title: 'Новая подзадача', parentId: parent.id } },
      ctx({ operationId: 'add-child', today: '2026-12-12', newIds: ['task-new', 'cycle-new'] }),
    );
    const compAfterAdd = add.ws.composites.find((c) => c.taskId === parent.id)!;
    expect(compAfterAdd.closedOn).toBeNull();
    expect(compAfterAdd.correctedClosedOn).toBeNull();
    expect(compAfterAdd.deadlineAtClose).toBeNull();
    expect(parentSummary(add.ws, parent.id)).toEqual({ status: 'active', closed: 2, total: 3, percent: 67 });
    const reopenedChange = add.changes.find((c) => c.entityKind === 'composite' && c.type === 'reopened')!;
    expect(reopenedChange).toBeTruthy();
    expect(reopenedChange.before).toMatchObject({ closedOn: '2026-12-11' });

    // Deleting all children (composition change) also reopens the parent and keeps history
    const wsEmpty = cloneWs(wsAfterClose);
    wsEmpty.tasks = wsEmpty.tasks.filter((t) => t.parentId !== parent.id);
    wsEmpty.atomics = wsEmpty.atomics.filter((a) => !ws.tasks.some((t) => t.parentId === parent.id && t.id === a.taskId));
    const syncEmpty = syncParentClosure(wsEmpty, parent.id, ctx({ operationId: 'sync-empty', today: '2026-12-13' }));
    expect(syncEmpty).not.toBeNull();
    expect(syncEmpty!.composite.closedOn).toBeNull();
    expect(syncEmpty!.changes[0]).toMatchObject({ type: 'reopened', before: { closedOn: '2026-12-11' }, after: { closedOn: null } });
  });
});
