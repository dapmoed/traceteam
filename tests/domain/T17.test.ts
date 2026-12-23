import { describe, expect, it } from 'vitest';
import { allocate, collectAllocations, minutesByDay, utilization } from '../../src/domain/allocation';
import {
  NO_AVAILABLE_TIME_TEXT,
  capacityWarnings,
  formatHours,
  percentText,
} from '../../src/domain/capacityReport';
import { effectiveCalendar } from '../../src/domain/calendar';
import { decide } from '../../src/application/commands';
import { makeDemo } from '../../src/dev/demo';
import type {
  Atomic,
  Context,
  Cycle,
  Employee,
  Filter,
  FrozenDay,
  Task,
  WorkCalendar,
  Workspace,
} from '../../src/domain/model';

const cal: WorkCalendar = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };
const emp = 'emp-1';

function filter(from: string, to: string, over: Partial<Filter> = {}): Filter {
  return { from, to, employeeIds: [], roleIds: [], workTypeIds: [], statuses: [], ...over };
}

function cyc(over: Partial<Cycle> = {}): Cycle {
  return {
    id: 'c1',
    taskId: 't1',
    sequence: 1,
    employeeId: emp,
    estimateMin: 1440,
    requestedDays: null,
    periods: [
      { id: 'p1', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 },
      { id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 1 },
    ],
    openedOn: '2026-12-01',
    closedOn: null,
    frozenAllocation: null,
    ...over,
  };
}

function task(id: string): Task {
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
  };
}

function employee(id: string, roleId: string): Employee {
  return { id, roleId, fullName: `Сотрудник ${id}`, color: '#66C58B', archivedAt: null };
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

/** Controlled workspace built on the demo catalogs (roles/calendar/absence types). */
function makeWs(spec: {
  employees: Employee[];
  tasks: Task[];
  atomics: Atomic[];
  cycles: Cycle[];
  frozenDays?: FrozenDay[];
  calendar?: WorkCalendar;
}): Workspace {
  const base = makeDemo(42, '2026-12-09');
  const calendar = spec.calendar ?? cal;
  return {
    ...base,
    calendar,
    absences: calendar.absences,
    employees: spec.employees,
    tasks: spec.tasks,
    atomics: spec.atomics,
    composites: [],
    cycles: spec.cycles,
    baselinePeriods: [],
    frozenDays: spec.frozenDays ?? [],
    dependencies: [],
    notes: [],
    events: [],
    meetings: [],
    agendaItems: [],
    deadlineChanges: [],
    trashGroups: [],
    calendarImports: [],
  };
}

function singleTaskWs(over: Partial<Cycle> = {}): Workspace {
  const role = 'role-1';
  return makeWs({
    employees: [employee(emp, role)],
    tasks: [task('t1')],
    atomics: [atomic('t1', 'c1')],
    cycles: [cyc({ employeeId: emp, ...over })],
  });
}

describe('T17 allocation and utilization', () => {
  it('T17 24h placed Monday and Wednesday gives 480, 0, 960 minutes', () => {
    const res = allocate(cyc(), cal);
    expect(minutesByDay(res.days, '2026-12-07', '2026-12-09')).toEqual([480, 0, 960]);
    expect(res.unallocatedMin).toBe(0);
    const wed = res.days.find((d) => d.day === '2026-12-09')!;
    expect(wed.overflowMin).toBe(480);
    expect(wed.minutes).toBe(960);
    const mon = res.days.find((d) => d.day === '2026-12-07')!;
    expect(mon.minutes).toBe(480);
    // The plan itself is never expanded by allocation
    expect(cyc().periods).toHaveLength(2);
  });

  it('T17 20h over five working days gives 8, 8, 4, 0, 0 hours', () => {
    const c = cyc({
      estimateMin: 1200,
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-11', workDays: 5, gapBefore: 0 }],
    });
    const res = allocate(c, cal);
    expect(minutesByDay(res.days, '2026-12-07', '2026-12-11')).toEqual([480, 480, 240, 0, 0]);
    expect(res.days.every((d) => d.overflowMin === 0)).toBe(true);
  });

  it('T17 estimate null uses capacity sum and marks duration estimate', () => {
    const res = allocate(cyc({ estimateMin: null }), cal);
    expect(minutesByDay(res.days, '2026-12-07', '2026-12-09')).toEqual([480, 0, 480]);
    expect(res.days.every((d) => d.estimatedByDuration)).toBe(true);
  });

  it('T17 no capacity returns unallocated minutes', () => {
    const res = allocate(cyc({ estimateMin: 480, periods: [] }), cal);
    expect(res.days).toEqual([]);
    expect(res.unallocatedMin).toBe(480);
    const weekend = allocate(
      cyc({
        estimateMin: 480,
        periods: [{ id: 'p1', start: '2026-12-12', end: '2026-12-13', workDays: 2, gapBefore: 0 }],
      }),
      cal,
    );
    expect(weekend.days).toEqual([]);
    expect(weekend.unallocatedMin).toBe(480);
  });

  it('T17 skips weekends, respects short day and skipped absence', () => {
    const cal2: WorkCalendar = {
      weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
      imports: {},
      overrides: { '2026-12-08': { day: '2026-12-08', kind: 'short', minutes: 480, label: 'Сокращённый день' } },
      absences: [],
    };
    const c = cyc({
      estimateMin: 1440,
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-13', workDays: 5, gapBefore: 0 }],
    });
    const res = allocate(c, cal2);
    // Mon 480, Tue short 420, Wed 480, Thu 60, Fri 0; weekend skipped
    expect(minutesByDay(res.days, '2026-12-07', '2026-12-13')).toEqual([480, 420, 480, 60, 0, 0, 0]);
  });

  it('T17 period over a weekend allocates only working days', () => {
    const c = cyc({
      estimateMin: 960,
      periods: [{ id: 'p1', start: '2026-12-11', end: '2026-12-15', workDays: 3, gapBefore: 0 }],
    });
    const res = allocate(c, cal);
    expect(res.days.map((d) => d.day)).toEqual(['2026-12-11', '2026-12-14', '2026-12-15']);
    expect(minutesByDay(res.days, '2026-12-11', '2026-12-15')).toEqual([480, 0, 0, 480, 0]);
  });

  it('T17 Wednesday load is 200% by minutes and 100% by duration; 8h overload warning does not extend the plan', () => {
    const ws = singleTaskWs();
    const wednesday = utilization(ws, filter('2026-12-09', '2026-12-09'));
    expect(wednesday).toHaveLength(1);
    expect(wednesday[0].availableMin).toBe(480);
    expect(wednesday[0].allocatedMin).toBe(960);
    expect(wednesday[0].minutesPercent).toBe(200);
    expect(wednesday[0].availableDays).toBe(1);
    expect(wednesday[0].plannedDays).toBe(1);
    expect(wednesday[0].durationPercent).toBe(100);
    expect(wednesday[0].overloadMin).toBe(480);
    expect(wednesday[0].peak).toEqual({ day: '2026-12-09', minutes: 960 });

    const week = utilization(ws, filter('2026-12-07', '2026-12-11'));
    expect(week[0].allocatedMin).toBe(1440);
    expect(week[0].availableMin).toBe(2400);
    expect(week[0].minutesPercent).toBe(60);
    expect(week[0].durationPercent).toBe(40);

    const periodsBefore = JSON.stringify(ws.cycles[0].periods);
    const warnings = capacityWarnings(ws, filter('2026-12-07', '2026-12-09'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({
      code: 'OVERLOAD',
      employeeId: emp,
      day: '2026-12-09',
      minutes: 480,
    });
    expect(warnings[0].message).toContain('8 ч');
    // Allocation warning must not expand or rewrite the plan
    expect(JSON.stringify(ws.cycles[0].periods)).toBe(periodsBefore);
  });

  it('T17 two parallel assignments on one day sum to 200% load with a 8h overload warning', () => {
    const role = 'role-1';
    const oneDay = (id: string): Cycle =>
      cyc({
        id: `c-${id}`,
        taskId: id,
        employeeId: emp,
        estimateMin: 480,
        periods: [{ id: `p-${id}`, start: '2026-12-10', end: '2026-12-10', workDays: 1, gapBefore: 0 }],
      });
    const ws = makeWs({
      employees: [employee(emp, role)],
      tasks: [task('t1'), task('t2')],
      atomics: [atomic('t1', 'c-t1'), atomic('t2', 'c-t2')],
      cycles: [oneDay('t1'), oneDay('t2')],
    });
    const util = utilization(ws, filter('2026-12-10', '2026-12-10'));
    expect(util[0].allocatedMin).toBe(960);
    expect(util[0].availableMin).toBe(480);
    expect(util[0].minutesPercent).toBe(200);
    expect(util[0].plannedDays).toBe(2);
    expect(util[0].durationPercent).toBe(200);
    expect(util[0].overloadMin).toBe(480);
    expect(util[0].peak).toEqual({ day: '2026-12-10', minutes: 960 });

    const warnings = capacityWarnings(ws, filter('2026-12-10', '2026-12-10'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0].code).toBe('OVERLOAD');
    expect(warnings[0].minutes).toBe(480);
  });

  it('T17 a short day overload warning reports 1h above the reduced capacity', () => {
    const shortCal: WorkCalendar = {
      weeklyMinutes: [480, 480, 480, 480, 480, 0, 0],
      imports: {},
      overrides: { '2026-12-08': { day: '2026-12-08', kind: 'short', minutes: 480, label: 'Сокращённый день' } },
      absences: [],
    };
    const ws = makeWs({
      employees: [employee(emp, 'role-1')],
      tasks: [task('t1')],
      atomics: [atomic('t1', 'c1')],
      cycles: [
        cyc({
          estimateMin: 960,
          periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
        }),
      ],
      calendar: shortCal,
    });
    const util = utilization(ws, filter('2026-12-07', '2026-12-08'));
    expect(util[0].allocatedMin).toBe(960);
    expect(util[0].availableMin).toBe(900);
    expect(util[0].overloadMin).toBe(60);
    const warnings = capacityWarnings(ws, filter('2026-12-07', '2026-12-08'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ code: 'OVERLOAD', day: '2026-12-08', minutes: 60 });
    expect(warnings[0].message).toContain('1 ч');
  });

  it('T17 16h Ivanov then 4h Sidorov give 20 planned hours for one atomic task', () => {
    const ivanov = 'ivanov';
    const sidorov = 'sidorov';
    const company = 'role-1';
    const frozenAllocation = [
      {
        day: '2026-12-07',
        minutes: 960,
        taskId: 't1',
        cycleId: 'c1',
        employeeId: ivanov,
        estimatedByDuration: false,
        overflowMin: 480,
      },
      {
        day: '2026-12-08',
        minutes: 0,
        taskId: 't1',
        cycleId: 'c1',
        employeeId: ivanov,
        estimatedByDuration: false,
        overflowMin: 0,
      },
    ];
    const firstCycle = cyc({
      id: 'c1',
      taskId: 't1',
      sequence: 1,
      employeeId: ivanov,
      estimateMin: 960,
      periods: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }],
      openedOn: '2026-12-07',
      closedOn: '2026-12-08',
      frozenAllocation,
    });
    const secondCycle = cyc({
      id: 'c2',
      taskId: 't1',
      sequence: 2,
      employeeId: sidorov,
      estimateMin: 240,
      periods: [{ id: 'p2', start: '2026-12-09', end: '2026-12-09', workDays: 1, gapBefore: 0 }],
      openedOn: '2026-12-09',
      closedOn: null,
      frozenAllocation: null,
    });
    const frozenDays: FrozenDay[] = [
      { cycleId: 'c1', day: '2026-12-07', employeeId: ivanov, minutes: 960, overflowMin: 480, estimatedByDuration: false },
      { cycleId: 'c1', day: '2026-12-08', employeeId: ivanov, minutes: 0, overflowMin: 0, estimatedByDuration: false },
    ];
    const ws = makeWs({
      employees: [employee(ivanov, company), employee(sidorov, company)],
      tasks: [task('t1')],
      atomics: [atomic('t1', 'c2', { firstPlan: [{ id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 }] })],
      cycles: [firstCycle, secondCycle],
      frozenDays,
    });
    // One atomic task, two cycles of the same task
    expect(ws.atomics.filter((a) => a.taskId === 't1')).toHaveLength(1);
    expect(ws.cycles.filter((c) => c.taskId === 't1')).toHaveLength(2);

    // Closed cycle uses frozen days only (960 on Monday, not 480/480 from re-allocation)
    const allocations = collectAllocations(ws, cal);
    expect(allocations.map((a) => [a.day, a.minutes])).toEqual([
      ['2026-12-07', 960],
      ['2026-12-08', 0],
      ['2026-12-09', 240],
    ]);
    expect(new Set(allocations.map((a) => a.taskId))).toEqual(new Set(['t1']));
    expect(allocations.reduce((sum, a) => sum + a.minutes, 0)).toBe(1200);

    const util = utilization(ws, filter('2026-12-07', '2026-12-09'));
    const byEmp = new Map(util.map((u) => [u.employeeId, u]));
    expect(byEmp.get(ivanov)!.allocatedMin).toBe(960);
    expect(byEmp.get(ivanov)!.peak).toEqual({ day: '2026-12-07', minutes: 960 });
    expect(byEmp.get(ivanov)!.overloadMin).toBe(480);
    expect(byEmp.get(sidorov)!.allocatedMin).toBe(240);
    expect(byEmp.get(ivanov)!.allocatedMin + byEmp.get(sidorov)!.allocatedMin).toBe(1200);
    // Filter by assignee counts only that employee's work of the same task
    const onlySidorov = utilization(ws, filter('2026-12-07', '2026-12-09', { employeeIds: [sidorov] }));
    expect(onlySidorov.map((u) => u.employeeId)).toEqual([sidorov]);
    expect(onlySidorov[0].allocatedMin).toBe(240);
  });

  it('T17 zero capacity gives null percents, unallocated warning and no available time text', () => {
    const ws = makeWs({
      employees: [employee(emp, 'role-1')],
      tasks: [task('t1')],
      atomics: [atomic('t1', 'c1')],
      cycles: [
        cyc({
          estimateMin: 480,
          periods: [{ id: 'p1', start: '2026-12-12', end: '2026-12-13', workDays: 2, gapBefore: 0 }],
        }),
      ],
    });
    const util = utilization(ws, filter('2026-12-12', '2026-12-13'));
    expect(util[0].availableMin).toBe(0);
    expect(util[0].availableDays).toBe(0);
    expect(util[0].minutesPercent).toBeNull();
    expect(util[0].durationPercent).toBeNull();
    const warnings = capacityWarnings(ws, filter('2026-12-12', '2026-12-13'));
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatchObject({ code: 'UNALLOCATED', taskId: 't1', employeeId: emp, minutes: 480 });
    expect(warnings[0].message).toContain(NO_AVAILABLE_TIME_TEXT);
    expect(percentText(null)).toBe(NO_AVAILABLE_TIME_TEXT);
    expect(percentText(200)).toBe('200%');
    expect(formatHours(480)).toBe('8 ч');
    expect(formatHours(90)).toBe('1.5 ч');
  });

  it('T17 utilization period filter covers only the selected week', () => {
    const ws = makeWs({
      employees: [employee(emp, 'role-1')],
      tasks: [task('t1')],
      atomics: [atomic('t1', 'c1')],
      cycles: [
        cyc({
          estimateMin: 960,
          periods: [{ id: 'p1', start: '2026-12-14', end: '2026-12-15', workDays: 2, gapBefore: 0 }],
        }),
      ],
    });
    const firstWeek = utilization(ws, filter('2026-12-07', '2026-12-11'));
    expect(firstWeek[0].allocatedMin).toBe(0);
    expect(firstWeek[0].plannedDays).toBe(0);
    expect(firstWeek[0].availableMin).toBe(2400);
    const secondWeek = utilization(ws, filter('2026-12-14', '2026-12-18'));
    expect(secondWeek[0].allocatedMin).toBe(960);
    expect(secondWeek[0].plannedDays).toBe(2);
    expect(secondWeek[0].availableMin).toBe(2400);
    expect(secondWeek[0].minutesPercent).toBe(40);
    expect(secondWeek[0].durationPercent).toBe(40);
  });

  it('T17 utilization demo filter by second week and employee filter', () => {
    const ws = makeDemo(42, '2026-12-09');
    const sidorov = ws.employees.find((e) => e.fullName.startsWith('Сидоров'))!;
    const secondWeek: Filter = { from: '2026-12-14', to: '2026-12-18', employeeIds: [], roleIds: [], workTypeIds: [], statuses: [] };
    const util = utilization(ws, secondWeek);
    expect(util.length).toBe(10);
    const sid = util.find((u) => u.employeeId === sidorov.id)!;
    expect(sid.availableMin).toBeLessThanOrEqual(2400);
    const filtered = utilization(ws, { ...secondWeek, employeeIds: [sidorov.id] });
    expect(filtered.map((u) => u.employeeId)).toEqual([sidorov.id]);
    // Only the selected period is counted: the current week has more hours than the next one
    const firstWeek = utilization(ws, { from: '2026-12-07', to: '2026-12-11', employeeIds: [sidorov.id], roleIds: [], workTypeIds: [], statuses: [] });
    expect(firstWeek[0].allocatedMin).toBeGreaterThan(sid.allocatedMin);
  });

  it('T17 closed cycle uses frozen days only, never re-allocation', () => {
    const ivanov = 'ivanov';
    const frozenAllocation = [
      {
        day: '2026-12-07',
        minutes: 240,
        taskId: 't1',
        cycleId: 'c1',
        employeeId: ivanov,
        estimatedByDuration: false,
        overflowMin: 0,
      },
    ];
    const ws = makeWs({
      employees: [employee(ivanov, 'role-1')],
      tasks: [task('t1')],
      atomics: [atomic('t1', 'c1', { status: 'closed' })],
      cycles: [
        cyc({
          id: 'c1',
          employeeId: ivanov,
          estimateMin: 1440,
          closedOn: '2026-12-07',
          frozenAllocation,
        }),
      ],
      frozenDays: [
        { cycleId: 'c1', day: '2026-12-07', employeeId: ivanov, minutes: 240, overflowMin: 0, estimatedByDuration: false },
      ],
    });
    const allocations = collectAllocations(ws, cal);
    expect(allocations).toHaveLength(1);
    expect(allocations[0].minutes).toBe(240);
    const util = utilization(ws, filter('2026-12-07', '2026-12-09'));
    expect(util[0].allocatedMin).toBe(240);
    expect(util[0].plannedDays).toBe(1);
  });

  it('T17 closing a planned task uses the real allocation provider', () => {
    const ws = makeDemo(42, '2026-12-09');
    const target = ws.tasks.find((t) => t.jiraKey === 'TT-127')!;
    const cycle = ws.cycles.find((c) => c.taskId === target.id)!;
    const ctx: Context = {
      now: '2026-12-09T10:00:00Z',
      today: '2026-12-09',
      operationId: 'op-t17-close',
      meetingId: null,
      newIds: [],
    };
    const res = decide(ws, { type: 'changeStatus', taskId: target.id, to: 'closed' }, ctx);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    const expected = allocate(cycle, effectiveCalendar(ws), ws.settings.standardWorkdayMinutes);
    expect(expected.unallocatedMin).toBe(0);
    const frozenWrites = res.value.writes.filter((w) => w.entity === 'frozen_day');
    expect(frozenWrites.map((w) => w.data?.day)).toEqual(expected.days.map((d) => d.day));
    expect(frozenWrites.map((w) => w.data?.minutes)).toEqual(expected.days.map((d) => d.minutes));
    expect(expected.days.map((d) => d.day)).toEqual(['2026-12-09', '2026-12-10', '2026-12-11']);
    expect(expected.days.map((d) => d.minutes)).toEqual([480, 480, 0]);
    const cycleWrite = res.value.writes.find((w) => w.entity === 'cycle')!;
    expect(cycleWrite.data?.closedOn).toBe('2026-12-09');
    expect(cycleWrite.data?.frozenAllocation).toEqual(expected.days);
    expect(res.value.changes.some((c) => c.entityKind === 'cycle' && c.type === 'closed')).toBe(true);
    expect(res.value.changes.some((c) => c.entityKind === 'atomic' && c.type === 'status_changed')).toBe(true);
  });
});
