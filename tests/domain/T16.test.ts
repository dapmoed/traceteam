import { describe, expect, it } from 'vitest';
import { place, split, materializePeriods } from '../../src/domain/schedule';
import { move, unplan } from '../../src/domain/move';
import type { Cycle, WorkCalendar } from '../../src/domain/model';

const baseCal: WorkCalendar = { weeklyMinutes: [480, 480, 480, 480, 480, 0, 0], imports: {}, overrides: {}, absences: [] };
const emp = 'emp-1';
const emp2 = 'emp-2';

function cyc(over: Partial<Cycle> = {}): Cycle {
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

function twoPeriods(secondStart: string): Cycle {
  // Mon 7 Dec + second period built manually with gap of one working day (Tue)
  return cyc({
    periods: [
      { id: 'p1', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 0 },
      { id: 'p2', start: secondStart, end: secondStart, workDays: 1, gapBefore: 1 },
    ],
    estimateMin: 960,
  });
}

describe('T16 move and unplan', () => {
  it('T16 grabbing second period on Wednesday and moving to Thursday shifts first to Tuesday', () => {
    const c = twoPeriods('2026-12-09'); // Mon + Wed (gap Tue)
    const moved = move(c, '2026-12-09', '2026-12-10', null, baseCal);
    expect(moved.periods.map((p) => p.start)).toEqual(['2026-12-08', '2026-12-10']);
    expect(moved.periods.map((p) => p.end)).toEqual(['2026-12-08', '2026-12-10']);
    expect(moved.periods[1].gapBefore).toBe(1);
    expect(moved.periods[0].workDays).toBe(1);
    expect(moved.periods[1].workDays).toBe(1);
    // Wednesday is free of this task
    expect(moved.periods.some((p) => p.start <= '2026-12-09' && p.end >= '2026-12-09')).toBe(false);
  });

  it('T16 Thu + Mon with one working Friday gap moves to Mon + Wed', () => {
    const c = cyc({
      periods: [
        { id: 'p1', start: '2026-12-03', end: '2026-12-03', workDays: 1, gapBefore: 0 },
        { id: 'p2', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 1 },
      ],
    });
    const moved = move(c, '2026-12-03', '2026-12-07', null, baseCal);
    expect(moved.periods.map((p) => p.start)).toEqual(['2026-12-07', '2026-12-09']);
    expect(moved.periods[1].gapBefore).toBe(1);
  });

  it('T16 day off on Tuesday makes gap Wednesday and second period Thursday', () => {
    const cal: WorkCalendar = {
      ...baseCal,
      absences: [{ id: 'a1', employeeId: emp, typeId: 'day_off', start: '2026-12-08', end: '2026-12-08', comment: null }],
    };
    const c = cyc({
      periods: [
        { id: 'p1', start: '2026-12-03', end: '2026-12-03', workDays: 1, gapBefore: 0 },
        { id: 'p2', start: '2026-12-07', end: '2026-12-07', workDays: 1, gapBefore: 1 },
      ],
    });
    const moved = move(c, '2026-12-03', '2026-12-07', null, cal);
    expect(moved.periods.map((p) => p.start)).toEqual(['2026-12-07', '2026-12-10']);
  });

  it('T16 grabbing dates inside longer periods keeps durations and gaps', () => {
    const c = cyc({
      periods: [
        { id: 'p1', start: '2026-12-07', end: '2026-12-08', workDays: 2, gapBefore: 0 },
        { id: 'p2', start: '2026-12-10', end: '2026-12-11', workDays: 2, gapBefore: 1 },
      ],
    });
    // grab second day of second period (Fri 11 Dec) → Thu 10 Dec
    const moved = move(c, '2026-12-11', '2026-12-10', null, baseCal);
    expect(moved.periods.map((p) => [p.start, p.end])).toEqual([
      ['2026-12-04', '2026-12-07'],
      ['2026-12-09', '2026-12-10'],
    ]);
    expect(moved.periods.map((p) => p.workDays)).toEqual([2, 2]);
    expect(moved.periods[1].gapBefore).toBe(1);
  });

  it('T16 dropping onto non-working day moves to next working day then back by offset', () => {
    const c = twoPeriods('2026-12-09');
    // grab Mon 7 (offset 0), drop Saturday 12 → Monday 14
    const moved = move(c, '2026-12-07', '2026-12-12', null, baseCal);
    expect(moved.periods[0].start).toBe('2026-12-14');
    expect(moved.periods[1].start).toBe('2026-12-16');
  });

  it('T16 vertical move changes assignee and uses target calendar', () => {
    const cal: WorkCalendar = {
      ...baseCal,
      absences: [{ id: 'a2', employeeId: emp2, typeId: 'vacation', start: '2026-12-07', end: '2026-12-09', comment: null }],
    };
    const c = twoPeriods('2026-12-09');
    const moved = move(c, '2026-12-07', '2026-12-07', emp2, cal);
    expect(moved.employeeId).toBe(emp2);
    // target 7 Dec is unavailable → next workable Thu 10; offset 0
    expect(moved.periods[0].start).toBe('2026-12-10');
    expect(moved.periods[1].start).toBe('2026-12-14');
  });

  it('T16 unplan clears only current periods and assignee', () => {
    const c = twoPeriods('2026-12-09');
    const firstPlan = c.periods.map((p) => ({ ...p }));
    const u = unplan(c);
    expect(u.periods).toEqual([]);
    expect(u.employeeId).toBeNull();
    expect(u.estimateMin).toBe(c.estimateMin);
    expect(u.id).toBe(c.id);
    expect(u.taskId).toBe(c.taskId);
    expect(firstPlan).toEqual(c.periods);
  });

  it('T16 move keeps original untouched when gesture is cancelled', () => {
    const c = twoPeriods('2026-12-09');
    const snapshot = JSON.stringify(c);
    const planned = move(c, '2026-12-09', '2026-12-10', null, baseCal);
    expect(planned).not.toEqual(c);
    expect(JSON.stringify(c)).toBe(snapshot);
  });

  it('T16 place/split/move keep period ids stable during move', () => {
    const placed = place(cyc({ estimateMin: 2400 }), emp, '2026-12-07', baseCal);
    const sp = split(placed, '2026-12-09', baseCal);
    const ids = sp.periods.map((p) => p.id);
    const moved = move(sp, '2026-12-07', '2026-12-08', null, baseCal);
    expect(moved.periods.map((p) => p.id)).toEqual(ids);
    const rebuilt = materializePeriods(sp, [{ workDays: 1, gapBefore: 0 }], emp, '2026-12-07', baseCal);
    expect(rebuilt[0].workDays).toBe(1);
  });
});
