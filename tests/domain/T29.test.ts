import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import {
  atomicOf,
  currentCycleOf,
  reportFilter,
  selectAtomicTasks,
  selectUpperTasks,
} from '../../src/domain/reportFilter';
import { comparePeriods, makeReport } from '../../src/domain/statistics';
import { analyticsView, formatSignedHours } from '../../src/application/analytics';
import { percentText } from '../../src/domain/capacityReport';
import { makeAnalyticsDemo } from '../../src/dev/analyticsDemo';
import { closedAt, stateAt } from '../../src/domain/reportState';
import type {
  Atomic,
  Composite,
  Cycle,
  DateOnly,
  Employee,
  Period,
  Role,
  Task,
  TaskEvent,
  WorkCalendar,
  WorkType,
  Workspace,
} from '../../src/domain/model';

const cal: WorkCalendar = {
  weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
  imports: {},
  overrides: {},
  absences: [],
};

const roles: Role[] = [
  { id: 'r-analyst', name: 'Аналитик', color: null, archivedAt: null },
  { id: 'r-dev', name: 'Разработчик', color: null, archivedAt: null },
];

const workTypes: WorkType[] = [
  { id: 'wt-analysis', name: 'Аналитика', color: '#f59799', archivedAt: null },
  { id: 'wt-dev', name: 'Разработка', color: '#66c58b', archivedAt: null },
  { id: 'wt-test', name: 'Тестирование', color: '#edca5a', archivedAt: null },
];

const employees: Employee[] = [
  { id: 'e-analyst', roleId: 'r-analyst', fullName: 'Иванов Илья', color: '#f59799', archivedAt: null },
  { id: 'e-dev', roleId: 'r-dev', fullName: 'Сидоров Алексей', color: '#66c58b', archivedAt: null },
  { id: 'e-dev2', roleId: 'r-dev', fullName: 'Смирнов Дмитрий', color: '#7bd09c', archivedAt: null },
];

function task(id: string, over: Partial<Task> = {}): Task {
  return {
    id,
    kind: 'atomic',
    parentId: null,
    title: id,
    description: null,
    jiraKey: null,
    position: 0,
    createdAt: '2026-12-01T09:00:00.000Z',
    trashGroupId: null,
    ...over,
  };
}

function atomic(taskId: string, over: Partial<Atomic> = {}): Atomic {
  return {
    taskId,
    workTypeId: null,
    status: 'active',
    firstStartedOn: '2026-12-01',
    firstPlan: null,
    latestCycleId: null,
    ...over,
  };
}

function cycle(id: string, taskId: string, over: Partial<Cycle> = {}): Cycle {
  return {
    id,
    taskId,
    sequence: 1,
    employeeId: null,
    estimateMin: 480,
    requestedDays: null,
    periods: [],
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
    ...over,
  };
}

function composite(taskId: string, over: Partial<Composite> = {}): Composite {
  return {
    taskId,
    leadAnalystId: 'e-analyst',
    initialDeadline: '2026-12-18',
    deadline: '2026-12-18',
    closedOn: null,
    correctedClosedOn: null,
    deadlineAtClose: null,
    ...over,
  };
}

function event(id: string, entityId: string, type: string, day: DateOnly): TaskEvent {
  return {
    id,
    operationId: 'op-1',
    rev: 1,
    ordinal: 1,
    at: `${day}T09:00:00.000Z`,
    day,
    entityKind: 'task',
    entityId,
    type,
    before: null,
    after: null,
    meetingId: null,
    comment: null,
  };
}

/**
 * Workspace of the check from docs/design/analytics.md: a composite parent
 * with three subtasks of 8, 16 and 8 hours and one standalone task of 4 hours.
 */
function makeCheckWorkspace(): Workspace {
  const periods = (id: string, start: DateOnly, end: DateOnly, workDays: number): Period[] => [
    { id, start, end, workDays, gapBefore: 0 },
  ];
  const tasks: Task[] = [
    task('t-parent', { kind: 'composite', title: 'Родитель', jiraKey: 'TT-1' }),
    task('t-c1', { parentId: 't-parent', title: 'Подзадача 8 ч', jiraKey: 'TT-2' }),
    task('t-c2', { parentId: 't-parent', title: 'Подзадача 16 ч', jiraKey: 'TT-3' }),
    task('t-c3', { parentId: 't-parent', title: 'Подзадача 8 ч', jiraKey: 'TT-4' }),
    task('t-solo', { title: 'Самостоятельная 4 ч', jiraKey: 'TT-5' }),
  ];
  const atomics: Atomic[] = [
    atomic('t-c1', { workTypeId: 'wt-dev', latestCycleId: 'cy-c1' }),
    atomic('t-c2', { workTypeId: 'wt-dev', latestCycleId: 'cy-c2' }),
    atomic('t-c3', { workTypeId: 'wt-test', latestCycleId: 'cy-c3' }),
    atomic('t-solo', { workTypeId: 'wt-analysis', latestCycleId: 'cy-solo' }),
  ];
  const cycles: Cycle[] = [
    cycle('cy-c1', 't-c1', { employeeId: 'e-dev', estimateMin: 480, periods: periods('p1', '2026-12-07', '2026-12-07', 1) }),
    cycle('cy-c2', 't-c2', { employeeId: 'e-dev', estimateMin: 960, periods: periods('p2', '2026-12-08', '2026-12-09', 2) }),
    cycle('cy-c3', 't-c3', { employeeId: 'e-dev2', estimateMin: 480, periods: periods('p3', '2026-12-10', '2026-12-10', 1) }),
    cycle('cy-solo', 't-solo', { employeeId: 'e-analyst', estimateMin: 240, periods: periods('p4', '2026-12-11', '2026-12-11', 1) }),
  ];
  return {
    schemaVersion: 1,
    datasetId: 'ds-1',
    generationId: 'gen-1',
    rev: 1,
    asOfDay: '2026-12-12',
    calendar: cal,
    settings: {
      jiraBaseUrl: 'https://jira.example',
      trashRetentionDays: 30,
      standardWorkdayMinutes: 480,
      hideChildrenOfDiscussed: false,
    },
    roles,
    employees,
    workTypes,
    absenceTypes: [],
    tasks,
    atomics,
    composites: [composite('t-parent')],
    cycles,
    baselinePeriods: [],
    frozenDays: [],
    dependencies: [],
    templates: [],
    templateRows: [],
    templateEdges: [],
    events: [
      event('ev-1', 't-parent', 'created', '2026-12-01'),
      event('ev-2', 't-c1', 'created', '2026-12-01'),
      event('ev-3', 't-c2', 'created', '2026-12-01'),
      event('ev-4', 't-c3', 'created', '2026-12-01'),
      event('ev-5', 't-solo', 'created', '2026-12-01'),
    ],
    notes: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
    absences: [],
    scheduleConflicts: [],
  };
}

const period = (from: DateOnly, to: DateOnly) => reportFilter({ from, to });

describe('T29 two levels of the analytics', () => {
  it('T29 the check gives 2 upper tasks, 4 atomic tasks and 36 hours', () => {
    const ws = makeCheckWorkspace();
    const filter = period('2026-12-07', '2026-12-13');
    const report = makeReport(ws, filter);

    expect(report.upper.tasks).toBe(2);
    expect(report.atomic.tasks).toBe(4);
    expect(report.atomic.minutes).toBe(36 * 60);
    // The parent does not double the hours of its children.
    expect(report.upper.minutes).toBe(36 * 60);
  });

  it('T29 one employee with two subtasks does not double the parent', () => {
    const ws = makeCheckWorkspace();
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13', employeeIds: ['e-dev'] });
    const report = makeReport(ws, filter);
    // The parent is not selected: its lead analyst is not the filtered employee.
    expect(report.upper.tasks).toBe(0);
    // The two subtasks of the filtered developer are counted once.
    expect(report.atomic.tasks).toBe(2);
    expect(report.atomic.minutes).toBe(24 * 60);
  });

  it('T29 the filter of a developer does not make the parent his', () => {
    const ws = makeCheckWorkspace();
    const filter = reportFilter({ from: '2026-12-07', to: '2026-12-13', employeeIds: ['e-dev'] });
    const upper = selectUpperTasks(ws, filter);
    expect(upper.map((t) => t.id)).not.toContain('t-parent');
    const atomic = selectAtomicTasks(ws, filter);
    expect(atomic.map((t) => t.id).sort()).toEqual(['t-c1', 't-c2']);
  });

  it('T29 the parent is selected by the lead analyst and by the type of a subtask', () => {
    const ws = makeCheckWorkspace();
    const byLead = selectUpperTasks(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13', employeeIds: ['e-analyst'] }));
    expect(byLead.map((t) => t.id)).toContain('t-parent');

    const byType = selectUpperTasks(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13', workTypeIds: ['wt-test'] }));
    // The parent has a subtask of the testing type.
    expect(byType.map((t) => t.id)).toContain('t-parent');

    const byMissingType = selectUpperTasks(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13', workTypeIds: ['wt-analysis'] }));
    // Only the standalone task has the analysis type.
    expect(byMissingType.map((t) => t.id)).toEqual(['t-solo']);
  });

  it('T29 the parent is counted once and an empty parent stays only in the upper row', () => {
    const ws = makeCheckWorkspace();
    ws.tasks.push(task('t-empty', { kind: 'composite', title: 'Пустой родитель' }));
    ws.composites.push(composite('t-empty'));
    const filter = period('2026-12-07', '2026-12-13');
    const report = makeReport(ws, filter);
    expect(report.upper.tasks).toBe(3);
    expect(report.atomic.tasks).toBe(4);
  });

  it('T29 the deleted task is not in the current selection', () => {
    const ws = makeCheckWorkspace();
    ws.tasks = ws.tasks.map((t) => (t.id === 't-solo' ? { ...t, trashGroupId: 'trash-1' } : t));
    const filter = period('2026-12-07', '2026-12-13');
    const report = makeReport(ws, filter);
    expect(report.upper.tasks).toBe(1);
    expect(report.atomic.tasks).toBe(3);
    expect(report.atomic.minutes).toBe(32 * 60);
  });

  it('T29 the hours of a work type are grouped once', () => {
    const ws = makeCheckWorkspace();
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const dev = report.workTypes.find((w) => w.workTypeId === 'wt-dev')!;
    expect(dev.minutes).toBe(24 * 60);
    expect(dev.tasks).toBe(2);
    const sum = report.workTypes.reduce((acc, w) => acc + w.minutes, 0);
    expect(sum).toBe(report.atomic.minutes);
  });

  it('T29 the graph of the transitions is separate from the snapshot', () => {
    const ws = makeCheckWorkspace();
    ws.events.push(event('ev-close', 't-c1', 'closed', '2026-12-10'));
    ws.events.push(event('ev-reopen', 't-c1', 'reopened', '2026-12-11'));
    const filter = period('2026-12-07', '2026-12-13');
    const report = makeReport(ws, filter);
    const day10 = report.timeline.find((p) => p.day === '2026-12-10')!;
    const day11 = report.timeline.find((p) => p.day === '2026-12-11')!;
    expect(day10.closed).toBe(1);
    expect(day11.reopened).toBe(1);

    const snapshot = stateAt(ws, '2026-12-11');
    expect(snapshot.closed).toBe(1);
    expect(snapshot.reopened).toBe(1);
    // The reopened task is not closed anymore: every task is open.
    const total = ws.tasks.filter((t) => !t.trashGroupId).length;
    expect(snapshot.openTasks).toBe(total);
    // Before the reopening the closed task was not open.
    expect(stateAt(ws, '2026-12-10').openTasks).toBe(total - 1);
  });

  it('T29 the pauses and the returns are calculated from the history', () => {
    const ws = makeCheckWorkspace();
    ws.events.push({
      ...event('ev-pause', 't-c2', 'status_changed', '2026-12-09'),
      after: { status: 'paused' },
    });
    ws.events.push({
      ...event('ev-resume', 't-c2', 'status_changed', '2026-12-11'),
      after: { status: 'active' },
    });
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const pause = report.returns.find((r) => r.kind === 'paused')!;
    expect(pause.taskId).toBe('t-c2');
    expect(pause.days).toBe(2);
  });

  it('T29 the empty base gives zero without an error', () => {
    const ws = makeCheckWorkspace();
    const report = makeReport(ws, period('2027-01-01', '2027-01-31'));
    expect(report.upper).toEqual({ tasks: 0, minutes: 0, workDays: 0 });
    expect(report.atomic).toEqual({ tasks: 0, minutes: 0, workDays: 0 });
    expect(report.workTypes).toEqual([]);
    expect(report.timeline.length).toBe(31);
  });

  it('T29 the end of the month and the week boundary are counted correctly', () => {
    const ws = makeDemo(42, '2026-12-09');
    const report = makeReport(ws, period('2026-11-30', '2026-12-01'));
    expect(report.timeline.length).toBe(2);
    expect(report.atomic.minutes).toBeGreaterThanOrEqual(0);
  });

  it('T29 a task with 16 h of Ivanov and 4 h of Sidorov gives 20 h and one task', () => {
    const ivanov: Employee = { id: 'e-ivanov', roleId: 'r-dev', fullName: 'Иванов Илья', color: '#66c58b', archivedAt: null };
    const sidorov: Employee = { id: 'e-sidorov', roleId: 'r-dev', fullName: 'Сидоров Алексей', color: '#7bd09c', archivedAt: null };
    const first = cycle('c1', 't1', {
      sequence: 1,
      employeeId: ivanov.id,
      estimateMin: 960,
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
      openedOn: '2026-12-07',
      closedOn: '2026-12-08',
    });
    const second = cycle('c2', 't1', {
      sequence: 2,
      employeeId: sidorov.id,
      estimateMin: 240,
      periods: [{ id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 }],
      openedOn: '2026-12-09',
      closedOn: null,
    });
    const ws: Workspace = {
      schemaVersion: 1,
      datasetId: 'ds-1',
      generationId: 'gen-1',
      rev: 1,
      asOfDay: '2026-12-09',
      calendar: cal,
      settings: {
        jiraBaseUrl: 'https://jira.example',
        trashRetentionDays: 30,
        standardWorkdayMinutes: 480,
        hideChildrenOfDiscussed: false,
      },
      roles,
      employees: [ivanov, sidorov],
      workTypes,
      absenceTypes: [],
      tasks: [task('t1', { title: 'Задача на два цикла', jiraKey: 'TT-1' })],
      atomics: [atomic('t1', { workTypeId: 'wt-dev', latestCycleId: 'c2', status: 'active' })],
      composites: [],
      cycles: [first, second],
      baselinePeriods: [],
      frozenDays: [
        { cycleId: 'c1', day: '2026-12-07', employeeId: ivanov.id, minutes: 960, overflowMin: 480, estimatedByDuration: false },
        { cycleId: 'c1', day: '2026-12-08', employeeId: ivanov.id, minutes: 0, overflowMin: 0, estimatedByDuration: false },
      ],
      dependencies: [],
      templates: [],
      templateRows: [],
      templateEdges: [],
      events: [],
      notes: [],
      meetings: [],
      agendaItems: [],
      deadlineChanges: [],
      trashGroups: [],
      calendarImports: [],
      absences: [],
      scheduleConflicts: [],
    };
    const range = period('2026-12-07', '2026-12-09');

    // No filter: both cycles belong to the same task and the task is counted once.
    const all = makeReport(ws, range);
    expect(all.atomic).toEqual({ tasks: 1, minutes: 1200, workDays: 3 });
    expect(all.upper).toEqual({ tasks: 1, minutes: 1200, workDays: 3 });
    expect(all.workTypes).toEqual([{ workTypeId: 'wt-dev', name: 'Разработка', minutes: 1200, tasks: 1 }]);

    // The filter of the employee applies to the executor of each cycle.
    const byIvanov = makeReport(ws, { ...range, employeeIds: [ivanov.id] });
    expect(byIvanov.atomic).toEqual({ tasks: 1, minutes: 960, workDays: 2 });
    expect(byIvanov.upper).toEqual({ tasks: 1, minutes: 960, workDays: 2 });

    const bySidorov = makeReport(ws, { ...range, employeeIds: [sidorov.id] });
    expect(bySidorov.atomic).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
    expect(bySidorov.upper).toEqual({ tasks: 1, minutes: 240, workDays: 1 });
  });

  it('T29 the report of Friday does not change after a closure on Monday', () => {
    const ws: Workspace = {
      schemaVersion: 1,
      datasetId: 'ds-1',
      generationId: 'gen-1',
      rev: 4,
      asOfDay: '2026-12-08',
      calendar: cal,
      settings: {
        jiraBaseUrl: 'https://jira.example',
        trashRetentionDays: 30,
        standardWorkdayMinutes: 480,
        hideChildrenOfDiscussed: false,
      },
      roles,
      employees: [employees[1]],
      workTypes,
      absenceTypes: [],
      tasks: [
        task('p1', { kind: 'composite', title: 'Родитель', jiraKey: 'TT-10' }),
        task('t1', { parentId: 'p1', title: 'Работа', jiraKey: 'TT-11' }),
      ],
      atomics: [atomic('t1', { workTypeId: 'wt-dev', latestCycleId: 'c1', status: 'closed' })],
      composites: [composite('p1', { leadAnalystId: employees[1].id })],
      cycles: [
        cycle('c1', 't1', {
          employeeId: employees[1].id,
          estimateMin: 960,
          periods: [{ id: 'p1', start: '2026-12-04', end: '2026-12-07', workDays: 2, gapBefore: 0 }],
          openedOn: '2026-12-04',
          closedOn: '2026-12-07',
        }),
      ],
      baselinePeriods: [],
      frozenDays: [
        { cycleId: 'c1', day: '2026-12-04', employeeId: employees[1].id, minutes: 480, overflowMin: 0, estimatedByDuration: false },
        { cycleId: 'c1', day: '2026-12-07', employeeId: employees[1].id, minutes: 480, overflowMin: 0, estimatedByDuration: false },
      ],
      dependencies: [],
      templates: [],
      templateRows: [],
      templateEdges: [],
      events: [
        { ...event('ev-1', 'p1', 'created', '2026-12-01'), ordinal: 1, rev: 1 },
        { ...event('ev-2', 't1', 'created', '2026-12-01'), ordinal: 2, rev: 1 },
        {
          ...event('ev-3', 't1', 'status_changed', '2026-12-04'),
          entityKind: 'atomic',
          rev: 2,
          ordinal: 1,
          before: { status: 'open' },
          after: { status: 'active' },
        },
        {
          ...event('ev-4', 't1', 'status_changed', '2026-12-07'),
          entityKind: 'atomic',
          rev: 3,
          ordinal: 1,
          before: { status: 'active' },
          after: { status: 'closed' },
        },
        {
          ...event('ev-5', 'p1', 'closed', '2026-12-07'),
          entityKind: 'composite',
          rev: 3,
          ordinal: 2,
          before: { closedOn: null },
          after: { closedOn: '2026-12-07' },
        },
        {
          ...event('ev-6', 't1', 'updated', '2026-12-08'),
          entityKind: 'atomic',
          rev: 4,
          ordinal: 1,
          before: { workTypeId: 'wt-analysis' },
          after: { workTypeId: 'wt-dev' },
        },
      ],
      notes: [],
      meetings: [],
      agendaItems: [],
      deadlineChanges: [],
      trashGroups: [],
      calendarImports: [],
      absences: [],
      scheduleConflicts: [],
    };

    const friday = reportFilter({ from: '2026-12-04', to: '2026-12-04' });
    const monday = reportFilter({ from: '2026-12-07', to: '2026-12-07' });
    const reportFriday = makeReport(ws, friday);
    expect(reportFriday.atomic).toEqual({ tasks: 1, minutes: 480, workDays: 1 });
    expect(reportFriday.upper).toEqual({ tasks: 1, minutes: 480, workDays: 1 });
    expect(reportFriday.levels.atomic).toMatchObject({ open: 0, active: 1, paused: 0, closed: 0 });
    expect(reportFriday.levels.upper).toMatchObject({ open: 0, active: 1, paused: 0, closed: 0 });

    // The report of Monday sees the closure.
    const reportMonday = makeReport(ws, monday);
    expect(reportMonday.levels.atomic).toMatchObject({ open: 0, active: 0, paused: 0, closed: 1 });
    expect(reportMonday.levels.upper).toMatchObject({ open: 0, active: 0, paused: 0, closed: 1 });
    expect(closedAt(ws, 't1', '2026-12-04')).toBe(false);
    expect(closedAt(ws, 't1', '2026-12-07')).toBe(true);
    expect(stateAt(ws, '2026-12-04').openTasks).toBe(2);
    expect(stateAt(ws, '2026-12-07').openTasks).toBe(0);

    // Without the Monday events the report of Friday is exactly the same.
    const fridayOnly: Workspace = {
      ...ws,
      rev: 2,
      atomics: [atomic('t1', { workTypeId: 'wt-dev', latestCycleId: 'c1', status: 'active' })],
      cycles: [
        cycle('c1', 't1', {
          employeeId: employees[1].id,
          estimateMin: 960,
          periods: [{ id: 'p1', start: '2026-12-04', end: '2026-12-07', workDays: 2, gapBefore: 0 }],
          openedOn: '2026-12-04',
          closedOn: null,
        }),
      ],
      frozenDays: [],
      events: ws.events.filter((item) => item.day <= '2026-12-04'),
    };
    expect(makeReport(fridayOnly, friday).levels).toEqual(reportFriday.levels);
    expect(makeReport(fridayOnly, friday).atomic).toEqual(reportFriday.atomic);
  });

  it('T29 the current cycle of a task with two cycles is the latest one', () => {
    const ws = makeCheckWorkspace();
    ws.cycles.push(cycle('cy-c1-2', 't-c1', { sequence: 2, employeeId: 'e-dev2', estimateMin: 240, periods: [] }));
    ws.atomics = ws.atomics.map((a) => (a.taskId === 't-c1' ? { ...a, latestCycleId: 'cy-c1-2' } : a));
    expect(currentCycleOf(ws, 't-c1')!.id).toBe('cy-c1-2');
    expect(atomicOf(ws, 't-c1')!.workTypeId).toBe('wt-dev');
  });
  it('T29 the comparison counts the demo week difference in hours with a sign', () => {
    const ws = makeAnalyticsDemo();
    const current = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const base = makeReport(ws, period('2026-11-30', '2026-12-06'));
    const comparison = comparePeriods(current, base);
    expect(comparison.upperMinutesDelta).toBe(18480);
    expect(comparison.atomicMinutesDelta).toBe(18480);
    expect(comparison.upperHoursDelta).toBe(308);
    expect(comparison.atomicHoursDelta).toBe(308);
    expect(formatSignedHours(comparison.upperHoursDelta)).toBe('+308');
    expect(formatSignedHours(-comparison.upperHoursDelta)).toBe('-308');
    expect(formatSignedHours(1.5)).toBe('+1.5');
    expect(formatSignedHours(-1.5)).toBe('-1.5');
    expect(formatSignedHours(0)).toBe('0');

    const reverse = comparePeriods(base, current);
    expect(reverse.upperHoursDelta).toBe(-308);
    expect(formatSignedHours(reverse.upperHoursDelta)).toBe('-308');

    // A fractional difference: 90 minutes is 1.5 hours and -1.5 hours in reverse.
    const fractionWs = makeCheckWorkspace();
    fractionWs.tasks = [task('t-fraction', { title: 'Дробные часы' })];
    fractionWs.atomics = [atomic('t-fraction', { workTypeId: 'wt-dev', latestCycleId: 'cy-fraction' })];
    fractionWs.composites = [];
    fractionWs.cycles = [
      cycle('cy-fraction', 't-fraction', {
        employeeId: 'e-dev',
        estimateMin: 90,
        periods: [{ id: 'p-fraction', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 }],
      }),
    ];
    fractionWs.events = [event('ev-fraction', 't-fraction', 'created', '2026-12-01')];
    const fraction = makeReport(fractionWs, period('2026-12-07', '2026-12-07'));
    const empty = makeReport(fractionWs, period('2026-12-14', '2026-12-14'));
    expect(comparePeriods(fraction, empty).upperHoursDelta).toBe(1.5);
    expect(comparePeriods(empty, fraction).upperHoursDelta).toBe(-1.5);
  });

  it('T29 a closure without a plan is counted by the event counter and the graph alike', () => {
    const ws = makeCheckWorkspace();
    ws.tasks.push(task('t-noplan', { title: 'Без плана', createdAt: '2026-12-01T09:00:00.000Z' }));
    ws.atomics.push(atomic('t-noplan', { status: 'closed', latestCycleId: 'cy-noplan', firstStartedOn: null }));
    ws.cycles.push(
      cycle('cy-noplan', 't-noplan', {
        employeeId: 'e-dev',
        estimateMin: null,
        periods: [],
        closedOn: '2026-12-09',
      }),
    );
    ws.events.push(event('ev-close-noplan', 't-noplan', 'closed', '2026-12-09'));
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const graphClosed = report.timelines.atomic.reduce((sum, point) => sum + point.closed, 0);
    expect(graphClosed).toBe(1);
    expect(report.levels.atomic.closedInPeriod).toBe(1);
    expect(report.withoutPlan.atomic).toBe(1);
  });

  it('T29 a task planned in the previous week is counted when it closes this week', () => {
    const ws = makeCheckWorkspace();
    ws.tasks = [task('t-prev', { title: 'План на прошлой неделе' })];
    ws.atomics = [atomic('t-prev', { workTypeId: 'wt-dev', status: 'closed', latestCycleId: 'c-prev' })];
    ws.composites = [];
    ws.cycles = [
      cycle('c-prev', 't-prev', {
        employeeId: 'e-dev',
        estimateMin: 480,
        periods: [{ id: 'p-prev', start: '2026-11-30', end: '2026-11-30', workDays: 1, gapBefore: 0 }],
        openedOn: '2026-11-30',
        closedOn: '2026-12-09',
      }),
    ];
    ws.frozenDays = [
      { cycleId: 'c-prev', day: '2026-11-30', employeeId: 'e-dev', minutes: 480, overflowMin: 0, estimatedByDuration: false },
    ];
    ws.events = [
      event('ev-prev-created', 't-prev', 'created', '2026-11-16'),
      event('ev-prev-closed', 't-prev', 'closed', '2026-12-09'),
    ];
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const graphClosed = report.timelines.atomic.reduce((sum, point) => sum + point.closed, 0);
    expect(report.atomic.minutes).toBe(0);
    expect(report.atomic.tasks).toBe(0);
    expect(graphClosed).toBe(1);
    expect(report.levels.atomic.closedInPeriod).toBe(1);
  });

  it('T29 the demo week reports the same closure events in the summary and the graph', () => {
    const ws = makeAnalyticsDemo();
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const graphClosed = report.timelines.atomic.reduce((sum, point) => sum + point.closed, 0);
    expect(graphClosed).toBe(12);
    expect(report.levels.atomic.closedInPeriod).toBe(12);
    // The snapshot status is a different measure: TT-273 was closed twice and reopened once.
    expect(report.levels.atomic.closed).toBe(11);
    const upperGraph = report.timelines.upper.reduce((sum, point) => sum + point.closed, 0);
    expect(upperGraph).toBe(report.levels.upper.closedInPeriod);
  });

  it('T29 the forecast distinguishes the selection residual from the real free capacity', () => {
    const ws = makeCheckWorkspace();
    ws.tasks = [task('t-dev', { title: 'Разработка' }), task('t-test', { title: 'Тестирование' })];
    ws.atomics = [
      atomic('t-dev', { workTypeId: 'wt-dev', latestCycleId: 'c-dev' }),
      atomic('t-test', { workTypeId: 'wt-test', latestCycleId: 'c-test' }),
    ];
    ws.composites = [];
    ws.cycles = [
      cycle('c-dev', 't-dev', {
        employeeId: 'e-dev',
        estimateMin: 240,
        periods: [{ id: 'p-dev', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 }],
      }),
      cycle('c-test', 't-test', {
        employeeId: 'e-dev',
        estimateMin: 120,
        periods: [{ id: 'p-test', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 }],
      }),
    ];
    const dayFilter = reportFilter({ from: '2026-12-07', to: '2026-12-07' });
    const all = makeReport(ws, dayFilter);
    const allDay = all.availability.find((item) => item.employeeId === 'e-dev' && item.day === '2026-12-07')!;
    expect(allDay.freeMin).toBe(120);
    expect(allDay.selectionFreeMin).toBe(120);

    const devFilter = reportFilter({ from: '2026-12-07', to: '2026-12-07', workTypeIds: ['wt-dev'] });
    const dev = makeReport(ws, devFilter);
    const devLoad = dev.utilization.find((item) => item.employeeId === 'e-dev')!;
    expect(devLoad.allocatedMin).toBe(240);
    expect(devLoad.availableMin).toBe(480);
    expect(devLoad.minutesPercent).toBe(50);
    const devDay = dev.availability.find((item) => item.employeeId === 'e-dev' && item.day === '2026-12-07')!;
    // The real free capacity accounts for the other work type; the selection residual only for the filter.
    expect(devDay.freeMin).toBe(120);
    expect(devDay.selectionFreeMin).toBe(240);

    // When the other work occupies the whole remaining day, the day is not offered as free.
    ws.cycles = ws.cycles.map((item) =>
      item.id === 'c-test' ? { ...item, estimateMin: 240 } : item,
    );
    const occupied = makeReport(ws, devFilter);
    expect(occupied.availability.some((item) => item.employeeId === 'e-dev' && item.day === '2026-12-07')).toBe(false);
  });

  it('T29 returns follow the selected tasks and a reassignment after reopening', () => {
    const ws = makeCheckWorkspace();
    ws.tasks = [
      task('t-target', { title: 'Возвращённая задача' }),
      task('t-other', { title: 'Другая задача' }),
    ];
    ws.atomics = [
      atomic('t-target', { workTypeId: 'wt-dev', status: 'closed', latestCycleId: 'c2', firstStartedOn: '2026-12-07' }),
      atomic('t-other', { workTypeId: 'wt-test', status: 'paused', latestCycleId: 'c-other', firstStartedOn: '2026-12-07' }),
    ];
    ws.composites = [];
    ws.cycles = [
      cycle('c1', 't-target', {
        sequence: 1,
        employeeId: 'e-dev',
        estimateMin: 960,
        periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
        openedOn: '2026-12-07',
        closedOn: '2026-12-08',
      }),
      cycle('c2', 't-target', {
        sequence: 2,
        employeeId: 'e-analyst',
        estimateMin: 240,
        periods: [{ id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 }],
        openedOn: '2026-12-09',
        closedOn: '2026-12-12',
      }),
      cycle('c-other', 't-other', {
        sequence: 1,
        employeeId: 'e-dev2',
        estimateMin: 480,
        periods: [{ id: 'p-other', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 }],
        openedOn: '2026-12-09',
        closedOn: null,
      }),
    ];
    ws.frozenDays = [
      { cycleId: 'c1', day: '2026-12-07', employeeId: 'e-dev', minutes: 480, overflowMin: 0, estimatedByDuration: false },
      { cycleId: 'c1', day: '2026-12-08', employeeId: 'e-dev', minutes: 480, overflowMin: 0, estimatedByDuration: false },
    ];
    const statusEvent = (id: string, taskId: string, day: DateOnly, ordinal: number, before: string, after: string): TaskEvent => ({
      ...event(id, taskId, 'status_changed', day),
      entityKind: 'atomic',
      ordinal,
      before: { status: before },
      after: { status: after },
    });
    ws.events = [
      statusEvent('ev-reopen', 't-target', '2026-12-09', 1, 'closed', 'active'),
      statusEvent('ev-pause', 't-target', '2026-12-10', 2, 'active', 'paused'),
      statusEvent('ev-resume', 't-target', '2026-12-11', 3, 'paused', 'active'),
      statusEvent('ev-close', 't-target', '2026-12-12', 4, 'active', 'closed'),
      statusEvent('ev-other-pause', 't-other', '2026-12-10', 5, 'active', 'paused'),
    ];
    const range = period('2026-12-07', '2026-12-13');

    const all = makeReport(ws, range);
    const target = all.returns.filter((item) => item.taskId === 't-target');
    expect(target.find((item) => item.kind === 'reopened')).toMatchObject({ at: '2026-12-09', days: 3 });
    expect(target.find((item) => item.kind === 'paused')).toMatchObject({ at: '2026-12-10', days: 1 });

    const bySidorov = makeReport(ws, { ...range, employeeIds: ['e-dev2'] });
    expect(bySidorov.returns.map((item) => item.taskId)).toEqual(['t-other']);

    const byAnalyst = makeReport(ws, { ...range, employeeIds: ['e-analyst'] });
    expect(byAnalyst.returns.every((item) => item.taskId === 't-target')).toBe(true);
    expect(byAnalyst.returns.length).toBeGreaterThan(0);

    const byTest = makeReport(ws, { ...range, workTypeIds: ['wt-test'] });
    expect(byTest.returns.map((item) => item.taskId)).toEqual(['t-other']);
  });

  it('T29 the plan-fact keeps the initial and current plans and leaves an unknown start unknown', () => {
    const ws = makeCheckWorkspace();
    ws.tasks = [
      task('t-moved', { title: 'Перенесённая задача', jiraKey: 'TT-10' }),
      task('t-unknown', { title: 'Закрыта без начала', jiraKey: 'TT-11' }),
      task('t-noplan', { title: 'Закрыта без плана', jiraKey: 'TT-12' }),
    ];
    ws.atomics = [
      atomic('t-moved', { workTypeId: 'wt-dev', status: 'closed', firstStartedOn: '2026-12-10', firstPlan: [{ id: 'fp-m', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 }], latestCycleId: 'c-moved' }),
      atomic('t-unknown', { workTypeId: 'wt-dev', status: 'closed', firstStartedOn: null, firstPlan: [{ id: 'fp-u', start: '2026-12-08', end: '2026-12-08', workDays: 1, gapBefore: 0 }], latestCycleId: 'c-unknown' }),
      atomic('t-noplan', { workTypeId: 'wt-dev', status: 'closed', firstStartedOn: null, firstPlan: null, latestCycleId: 'c-noplan' }),
    ];
    ws.composites = [];
    ws.cycles = [
      cycle('c-moved', 't-moved', {
        employeeId: 'e-dev',
        estimateMin: 240,
        periods: [{ id: 'p-m', start: '2026-12-10', end: '2026-12-10', workDays: 1, gapBefore: 0 }],
        closedOn: '2026-12-11',
      }),
      cycle('c-unknown', 't-unknown', {
        employeeId: 'e-dev',
        estimateMin: 240,
        periods: [{ id: 'p-u', start: '2026-12-08', end: '2026-12-08', workDays: 1, gapBefore: 0 }],
        closedOn: '2026-12-09',
      }),
      cycle('c-noplan', 't-noplan', {
        employeeId: 'e-dev',
        estimateMin: null,
        periods: [],
        closedOn: '2026-12-09',
      }),
    ];
    ws.frozenDays = [
      { cycleId: 'c-moved', day: '2026-12-10', employeeId: 'e-dev', minutes: 240, overflowMin: 0, estimatedByDuration: false },
      { cycleId: 'c-unknown', day: '2026-12-08', employeeId: 'e-dev', minutes: 240, overflowMin: 0, estimatedByDuration: false },
    ];
    ws.events = [
      event('ev-moved-closed', 't-moved', 'closed', '2026-12-11'),
      event('ev-unknown-closed', 't-unknown', 'closed', '2026-12-09'),
      event('ev-noplan-closed', 't-noplan', 'closed', '2026-12-09'),
    ];
    const report = makeReport(ws, period('2026-12-07', '2026-12-13'));
    const moved = report.planFact.find((row) => row.taskId === 't-moved');
    expect(moved).toMatchObject({
      initialStart: '2026-12-07',
      initialEnd: '2026-12-07',
      currentStart: '2026-12-10',
      currentEnd: '2026-12-10',
      actualStart: '2026-12-10',
      actualClose: '2026-12-11',
      shiftDays: 3,
    });
    const unknown = report.planFact.find((row) => row.taskId === 't-unknown');
    expect(unknown).toMatchObject({
      initialStart: '2026-12-08',
      currentStart: '2026-12-08',
      actualStart: null,
      actualClose: '2026-12-09',
      shiftDays: 0,
    });
    const noplan = report.planFact.find((row) => row.taskId === 't-noplan');
    expect(noplan).toMatchObject({
      initialStart: null,
      currentStart: null,
      actualStart: null,
      actualClose: '2026-12-09',
      shiftDays: null,
    });

    // The filters limit the plan-fact selection in the same way as the report.
    const onlyDev = makeReport(ws, reportFilter({ from: '2026-12-07', to: '2026-12-13', workTypeIds: ['wt-test'] }));
    expect(onlyDev.planFact).toEqual([]);
  });

  it('T29 zero capacity has no percent while a free working week has zero percent', () => {
    const zero = { ...makeCheckWorkspace(), employees: [] };
    const noCapacity = analyticsView(zero, period('2026-12-07', '2026-12-13'));
    expect(noCapacity.load.availableMin).toBe(0);
    expect(noCapacity.load.percent).toBeNull();
    expect(noCapacity.load.availableDays).toBe(0);
    expect(noCapacity.load.dayPercent).toBeNull();
    expect(percentText(noCapacity.load.percent)).toBe('Нет доступного времени');

    const freeWs = makeCheckWorkspace();
    freeWs.cycles = [];
    const free = analyticsView(freeWs, period('2026-12-07', '2026-12-13'));
    expect(free.load.availableMin).toBeGreaterThan(0);
    expect(free.load.minutes).toBe(0);
    expect(free.load.percent).toBe(0);
    expect(free.load.dayPercent).toBe(0);
    expect(percentText(free.load.percent)).toBe('0%');
  });

});
