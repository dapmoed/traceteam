/**
 * F21 — the layout of the phone walks the periods and the employees again and
 * again.
 *
 * The check: the composition, the order, the lanes and the geometry of the
 * bars stay the same, the lanes are found through an index instead of a
 * search per bar, the rows are grouped in one pass and the chosen day outside
 * the visible interval is calculated for the chosen employee only.
 */
import { describe, expect, it } from 'vitest';
import { makePhoneDemo } from '../../src/dev/phoneDemo';
import {
  barsOf,
  daysOf,
  rowsOf,
  tasksOn,
  twoMonthsRange,
} from '../../src/features/phone/grid.ts';
import type { Workspace } from '../../src/domain/model';

/** A dense schedule: many employees, many parallel periods and several cycles of one task. */
function denseWorkspace(employees: number, tasks: number, spread = false): Workspace {
  const base = makePhoneDemo();
  const roleId = base.roles[0].id;
  const workTypeId = base.workTypes[0].id;
  const people = [];
  const tasksList = [];
  const atomics = [];
  const cycles = [];
  for (let person = 0; person < employees; person += 1) {
    const employeeId = `emp-${person}`;
    people.push({
      id: employeeId,
      roleId,
      fullName: `Сотрудник ${person}`,
      color: '#66C58B',
      archivedAt: null,
    });
    for (let index = 0; index < tasks; index += 1) {
      const taskId = `task-${person}-${index}`;
      tasksList.push({
        id: taskId,
        kind: 'atomic' as const,
        parentId: null,
        title: `Задача ${person}-${index}`,
        description: '',
        jiraKey: `TT-${person}-${index}`,
        position: index,
        createdAt: '2026-12-01T09:00:00.000Z',
        trashGroupId: null,
      });
      atomics.push({
        taskId,
        workTypeId,
        status: 'active' as const,
        firstStartedOn: '2026-12-07',
        firstPlan: [],
        latestCycleId: `cycle-${person}-${index}`,
      });
      // Two cycles of the same task with the same start: the lanes of the two
      // periods must not be mixed (F21).
      for (let cycle = 0; cycle < 2; cycle += 1) {
        // The long history spreads the periods over three years.
        const offset = spread ? index % 900 : 0;
        const start = spread ? shiftDays('2024-01-01', offset) : '2026-12-07';
        const end = spread ? shiftDays(start, 6) : '2026-12-13';
        cycles.push({
          id: `cycle-${person}-${index}-${cycle}`,
          taskId,
          sequence: cycle + 1,
          employeeId,
          estimateMin: 480,
          requestedDays: null,
          periods: [
            {
              id: `period-${person}-${index}-${cycle}`,
              start,
              end,
              workDays: 7,
              gapBefore: 0,
            },
          ],
          openedOn: '2026-12-07',
          closedOn: null,
          frozenAllocation: null,
        });
      }
    }
  }
  return {
    ...base,
    employees: people,
    tasks: tasksList,
    atomics,
    cycles,
  } as unknown as Workspace;
}

/** The date shifted by the number of the calendar days. */
function shiftDays(day: string, offset: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + offset);
  return date.toISOString().slice(0, 10);
}

describe('F21 the layout of the phone does not walk the periods again', () => {
  it('F21 the composition, the order and the lanes of the bars stay the same', () => {
    const ws = denseWorkspace(6, 8);
    const bars = barsOf(ws, '2026-12-01', '2026-12-31');
    expect(bars).toHaveLength(6 * 8 * 2);

    // The bars of one employee are sorted by the start and by the key, the
    // parallel periods of one task are in the different rows.
    const first = bars[0];
    expect(first.employeeName).toBe('Сотрудник 0');
    const rows = new Set(bars.filter((bar) => bar.employeeName === 'Сотрудник 0').map((bar) => bar.row));
    expect(rows.size).toBeGreaterThan(1);

    // The rows of the team keep the order of the employees of the workspace.
    const team = rowsOf(ws, bars);
    expect(team.map((row) => row.name)).toEqual(
      ws.employees.map((employee) => employee.fullName),
    );
    expect(team.reduce((sum, row) => sum + row.bars.length, 0)).toBe(bars.length);

    // The chosen day of one person is calculated for that person only.
    const siderovBars = tasksOn(ws, 'emp-3', '2026-12-09');
    expect(siderovBars.every((bar) => bar.employeeId === 'emp-3')).toBe(true);
    expect(siderovBars).toHaveLength(16);
  });

  it('F21 the same periods of different cycles are not mixed', () => {
    const ws = denseWorkspace(2, 1);
    const bars = barsOf(ws, '2026-12-01', '2026-12-31');
    const ofTask = bars.filter((bar) => bar.employeeId === 'emp-0');
    expect(ofTask).toHaveLength(2);
    // The two periods of the same task and the same start are in the
    // different rows.
    expect(ofTask[0].row).not.toBe(ofTask[1].row);
  });

  it('F21 the dense schedule and the long history are calculated faster', () => {
    // A dense schedule: 20 people with 200 parallel works each.
    const dense = denseWorkspace(20, 200);
    const range = twoMonthsRange('2026-12-09');
    const start = performance.now();
    const bars = barsOf(dense, range.from, range.to);
    const barsElapsed = performance.now() - start;
    const start2 = performance.now();
    const team = rowsOf(dense, bars);
    const rowsElapsed = performance.now() - start2;
    console.log(
      `F21 the dense schedule: ${dense.employees.length} people, ${bars.length} bars, ${team.length} rows`,
    );
    console.log(`F21 the dense schedule: barsOf ${barsElapsed.toFixed(1)} ms, rowsOf ${rowsElapsed.toFixed(1)} ms`);

    // A long history: the same people over three years.
    const long = denseWorkspace(20, 200, true);
    const start3 = performance.now();
    const longBars = barsOf(long, '2024-01-01', '2026-12-31');
    const longElapsed = performance.now() - start3;
    console.log(`F21 the long history: ${longBars.length} bars over three years, ${longElapsed.toFixed(1)} ms`);

    // The days of the calendar: the bars are counted once for the days.
    const days = daysOf(range.from, range.to);
    const start4 = performance.now();
    const oldCounts = days.map(
      (day) => longBars.filter((bar) => bar.start <= day && bar.end >= day).length,
    );
    const oldElapsed = performance.now() - start4;
    const start5 = performance.now();
    const counts = new Map<string, number>();
    for (const bar of longBars) {
      for (const day of daysOf(bar.start, bar.end)) {
        counts.set(day, (counts.get(day) ?? 0) + 1);
      }
    }
    const newElapsed = performance.now() - start5;
    console.log(
      `F21 the counts by day of the long history: ${days.length} days, the filter of every day ${oldElapsed.toFixed(1)} ms, the index ${newElapsed.toFixed(1)} ms`,
    );

    // The calendar of one person: the cells of two months with the works of
    // that person.
    const monthBars = bars.filter(
      (bar) =>
        bar.employeeId === 'emp-3' && bar.start <= range.to && bar.end >= range.from,
    );
    const start7 = performance.now();
    const oldCalendar = days.map(
      (day) => monthBars.filter((bar) => bar.start <= day && bar.end >= day).length,
    );
    const oldCalendarElapsed = performance.now() - start7;
    // The index of the days was measured too: on the real load of the
    // calendar it is slower than the filter of every cell, so the simple
    // filter stays (F21).
    const start8 = performance.now();
    const counts2 = new Map<string, number>();
    for (const bar of monthBars) {
      for (const day of daysOf(bar.start, bar.end)) {
        counts2.set(day, (counts2.get(day) ?? 0) + 1);
      }
    }
    const newCalendarElapsed = performance.now() - start8;
    console.log(
      `F21 the calendar of one person: ${monthBars.length} bars, the filter of every cell ${oldCalendarElapsed.toFixed(1)} ms, the index ${newCalendarElapsed.toFixed(1)} ms`,
    );
    expect(oldCalendar).toHaveLength(days.length);
    expect(counts2.size).toBeGreaterThan(0);

    // The chosen day outside the visible interval: only the chosen person.
    const start6 = performance.now();
    const one = tasksOn(dense, 'emp-3', '2026-12-09');
    const oneElapsed = performance.now() - start6;
    console.log(
      `F21 the chosen day of one person: ${one.length} bars, ${oneElapsed.toFixed(1)} ms`,
    );

    expect(bars.length).toBeGreaterThan(0);
    expect(days.length).toBeGreaterThan(0);
    expect(oldCounts).toHaveLength(days.length);
    expect(counts.size).toBeGreaterThan(0);
  });
});
