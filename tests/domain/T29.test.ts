import { describe, expect, it } from 'vitest';
import { makeDemo } from '../../src/dev/demo';
import {
  atomicOf,
  currentCycleOf,
  reportFilter,
  selectAtomicTasks,
  selectUpperTasks,
} from '../../src/domain/reportFilter';
import { makeReport } from '../../src/domain/statistics';
import { stateAt } from '../../src/domain/reportState';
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

  it('T29 the current cycle of a task with two cycles is the latest one', () => {
    const ws = makeCheckWorkspace();
    ws.cycles.push(cycle('cy-c1-2', 't-c1', { sequence: 2, employeeId: 'e-dev2', estimateMin: 240, periods: [] }));
    ws.atomics = ws.atomics.map((a) => (a.taskId === 't-c1' ? { ...a, latestCycleId: 'cy-c1-2' } : a));
    expect(currentCycleOf(ws, 't-c1')!.id).toBe('cy-c1-2');
    expect(atomicOf(ws, 't-c1')!.workTypeId).toBe('wt-dev');
  });
});
