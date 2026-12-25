import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import { deadlineReport, shiftInWorkdays } from '../../src/domain/deadlineReport';
import { reportFilter } from '../../src/domain/reportFilter';
import { comparePeriods, makeReport } from '../../src/domain/statistics';
import { stateAt } from '../../src/domain/reportState';
import type { Composite, DateOnly, Task, Workspace } from '../../src/domain/model';

const demo = () => makeDemo(42, '2026-12-09');

function composite(over: Partial<Composite> = {}): Composite {
  return {
    taskId: 't1',
    leadAnalystId: 'e1',
    initialDeadline: '2026-12-10',
    deadline: '2026-12-10',
    closedOn: null,
    correctedClosedOn: null,
    deadlineAtClose: null,
    ...over,
  };
}

function parentTask(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    kind: 'composite',
    parentId: null,
    title: id,
    description: null,
    jiraKey: id.toUpperCase(),
    position: 0,
    createdAt: '2026-11-01T09:00:00.000Z',
    trashGroupId: null,
    ...over,
  };
}

/** Workspace with three composite parents of the example of the mockup. */
function makeDeadlineWorkspace(): Workspace {
  const ws = demo();
  const lead = ws.employees.find((e) => e.fullName.startsWith('Иванов'))!.id;
  const tasks: Task[] = [
    parentTask('tt-114'),
    parentTask('tt-109'),
    parentTask('tt-112'),
    parentTask('tt-standalone'),
  ];
  // The standalone parent is closed later than its deadline.
  ws.tasks = [...ws.tasks, ...tasks];
  ws.composites = [
    // Renegotiated from 4 to 9 December and closed on 8 December: only the
    // current deadline is met.
    composite({ taskId: 'tt-114', leadAnalystId: lead, initialDeadline: '2026-12-04', deadline: '2026-12-09', closedOn: '2026-12-08', deadlineAtClose: '2026-12-09' }),
    // Closed exactly on the deadline.
    composite({ taskId: 'tt-109', leadAnalystId: lead, initialDeadline: '2026-12-08', deadline: '2026-12-08', closedOn: '2026-12-08', deadlineAtClose: '2026-12-08' }),
    // Closed later than both deadlines.
    composite({ taskId: 'tt-112', leadAnalystId: lead, initialDeadline: '2026-12-05', deadline: '2026-12-05', closedOn: '2026-12-10', deadlineAtClose: '2026-12-05' }),
    // A standalone atomic task, not a parent: it has no composite record.
    composite({ taskId: 'tt-standalone', leadAnalystId: lead, initialDeadline: '2026-12-05', deadline: '2026-12-05', closedOn: '2026-12-10', deadlineAtClose: '2026-12-05' }),
  ];
  // The fourth record belongs to an atomic task, so it does not take part.
  const standalone = ws.tasks.find((t) => t.id === 'tt-standalone')!;
  standalone.kind = 'atomic';
  ws.composites = ws.composites.filter((c) => c.taskId !== 'tt-standalone');
  return ws;
}

describe('T30 obligations to the customer', () => {
  it('T30 the example gives 2 of 3 by the current deadline and 1 of 3 by the initial one', () => {
    const ws = makeDeadlineWorkspace();
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    expect(report.closedCount).toBe(3);
    expect(report.onTimeCurrent).toBe(2);
    expect(report.onTimeInitial).toBe(1);
  });

  it('T30 an overdue standalone atomic task changes no denominator', () => {
    const ws = makeDeadlineWorkspace();
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    const standalone = report.details.find((d) => d.taskId === 'tt-standalone');
    expect(standalone).toBeUndefined();
    expect(report.closedCount).toBe(3);
  });

  it('T30 the equality of the dates counts as meeting the deadline', () => {
    const ws = makeDeadlineWorkspace();
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    const tt109 = report.details.find((d) => d.taskId === 'tt-109')!;
    expect(tt109.metCurrent).toBe(true);
    expect(tt109.metInitial).toBe(true);
  });

  it('T30 the correction of the completion date moves the result between the months', () => {
    const ws = makeDeadlineWorkspace();
    const january = deadlineReport(ws, reportFilter({ from: '2026-01-01', to: '2026-01-31' }));
    const february = deadlineReport(ws, reportFilter({ from: '2026-02-01', to: '2026-02-28' }));
    expect(january.closedCount).toBe(0);
    expect(february.closedCount).toBe(0);

    // The parent closed on 31 January is corrected to 1 February.
    ws.composites = ws.composites.map((c) =>
      c.taskId === 'tt-109' ? { ...c, closedOn: '2026-01-31', correctedClosedOn: '2026-02-01', deadlineAtClose: '2026-02-01' } : c,
    );
    const jan = deadlineReport(ws, reportFilter({ from: '2026-01-01', to: '2026-01-31' }));
    const feb = deadlineReport(ws, reportFilter({ from: '2026-02-01', to: '2026-02-28' }));
    expect(jan.closedCount).toBe(0);
    expect(feb.closedCount).toBe(1);
    expect(feb.onTimeCurrent).toBe(1);
  });

  it('T30 a reopened parent is excluded from the closed share', () => {
    const ws = makeDeadlineWorkspace();
    ws.composites = ws.composites.map((c) =>
      c.taskId === 'tt-109' ? { ...c, closedOn: null, correctedClosedOn: null, deadlineAtClose: null } : c,
    );
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    expect(report.closedCount).toBe(2);
    expect(report.onTimeCurrent).toBe(1);
    expect(report.onTimeInitial).toBe(0);
  });

  it('T30 the filters of the employee, the role and the type share the same selection', () => {
    const ws = makeDeadlineWorkspace();
    const lead = ws.employees.find((e) => e.fullName.startsWith('Иванов'))!;
    const byEmployee = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31', employeeIds: [lead.id] }));
    expect(byEmployee.closedCount).toBe(3);

    const other = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const byOther = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31', employeeIds: [other.id] }));
    expect(byOther.closedCount).toBe(0);
    expect(byOther.details.length).toBe(0);

    const roleId = ws.roles.find((r) => r.id === lead.roleId)!.id;
    const byRole = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31', roleIds: [roleId] }));
    expect(byRole.closedCount).toBe(3);
  });

  it('T30 an empty base gives no data instead of a wrong share', () => {
    const ws = makeDeadlineWorkspace();
    const report = deadlineReport(ws, reportFilter({ from: '2027-01-01', to: '2027-01-31' }));
    expect(report.closedCount).toBe(0);
    expect(report.onTimeCurrent).toBe(0);
    expect(report.onTimeInitial).toBe(0);
    expect(report.meanShiftWorkdays).toBeNull();
  });

  it('T30 the overdue and the risk are reported for the open parents', () => {
    const ws = makeDeadlineWorkspace();
    ws.tasks.push(parentTask('tt-open'));
    ws.composites.push(composite({ taskId: 'tt-open', initialDeadline: '2026-12-01', deadline: '2026-12-01' }));
    ws.tasks.push(parentTask('tt-soon'));
    ws.composites.push(composite({ taskId: 'tt-soon', initialDeadline: '2026-12-14', deadline: '2026-12-14' }));

    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    expect(report.overdue).toBe(1);
    expect(report.atRisk).toBe(1);
    expect(report.closedCount).toBe(3);
  });

  it('T30 the shift of the deadline is counted in working days with a sign', () => {
    const ws = makeDeadlineWorkspace();
    ws.deadlineChanges.push({
      id: 'dc-1',
      taskId: 'tt-114',
      oldDay: '2026-12-04',
      newDay: '2026-12-09',
      comment: null,
      eventId: 'ev-1',
    });
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    expect(report.changes).toBe(1);
    expect(report.meanShiftWorkdays).toBe(3);
    const detail = report.details.find((d) => d.taskId === 'tt-114')!;
    expect(detail.shiftWorkdays).toBe(3);
    // The shift of the deadline does not change the agreed deadline of the child.
    expect(shiftInWorkdays(ws, '2026-12-04' as DateOnly, '2026-12-09' as DateOnly)).toBe(3);
  });

  it('T30 the actual completion date of the last child does not rewrite the deadline', () => {
    const ws = makeDeadlineWorkspace();
    const report = deadlineReport(ws, reportFilter({ from: '2026-12-01', to: '2026-12-31' }));
    const tt112 = report.details.find((d) => d.taskId === 'tt-112')!;
    expect(tt112.deadline).toBe('2026-12-05');
    expect(tt112.initialDeadline).toBe('2026-12-05');
    expect(tt112.metCurrent).toBe(false);
  });

  it('T30 correcting the close date 31 January to 1 February changes only the deadline selection', () => {
    const ws = makeDeadlineWorkspace();
    ws.composites = ws.composites.map((c) =>
      c.taskId === 'tt-109'
        ? { ...c, closedOn: '2026-01-31', correctedClosedOn: '2026-01-31', deadline: '2026-02-01', deadlineAtClose: '2026-02-01' }
        : c,
    );
    const january = reportFilter({ from: '2026-01-01', to: '2026-01-31' });
    const february = reportFilter({ from: '2026-02-01', to: '2026-02-28' });
    const janDeadlinesBefore = deadlineReport(ws, january);
    const febDeadlinesBefore = deadlineReport(ws, february);
    expect(janDeadlinesBefore.closedCount).toBe(1);
    expect(febDeadlinesBefore.closedCount).toBe(0);
    const janReportBefore = makeReport(ws, january);
    const febReportBefore = makeReport(ws, february);
    const janStateBefore = stateAt(ws, '2026-01-31');
    const febStateBefore = stateAt(ws, '2026-02-01');
    const eventsBefore = JSON.stringify(ws.events);

    ws.composites = ws.composites.map((c) =>
      c.taskId === 'tt-109' ? { ...c, correctedClosedOn: '2026-02-01' } : c,
    );
    const janDeadlinesAfter = deadlineReport(ws, january);
    const febDeadlinesAfter = deadlineReport(ws, february);
    expect(janDeadlinesAfter.closedCount).toBe(0);
    expect(febDeadlinesAfter.closedCount).toBe(1);
    expect(febDeadlinesAfter.onTimeCurrent).toBe(1);
    // The report, the state and the event journal are not rewritten.
    expect(makeReport(ws, january)).toEqual(janReportBefore);
    expect(makeReport(ws, february)).toEqual(febReportBefore);
    expect(stateAt(ws, '2026-01-31')).toEqual(janStateBefore);
    expect(stateAt(ws, '2026-02-01')).toEqual(febStateBefore);
    expect(JSON.stringify(ws.events)).toBe(eventsBefore);
  });

  it('T30 the comparison of the periods shows the absolute difference with an empty base', () => {
    const ws = makeDeadlineWorkspace();
    const current = makeReport(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13' }));
    const base = makeReport(ws, reportFilter({ from: '2026-01-01', to: '2026-01-31' }));
    const comparison = comparePeriods(current, base);
    expect(comparison.emptyBase).toBe(true);
    expect(comparison.upperMinutesPercent).toBeNull();
    expect(comparison.atomicMinutesPercent).toBeNull();
    expect(comparison.atomicMinutesDelta).toBe(current.atomic.minutes);
  });
});
